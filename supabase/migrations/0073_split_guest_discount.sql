-- ============================================================
-- 0073_split_guest_discount.sql
--
-- Split-by-item: a discount belongs to ONE guest's payment, not to the bill.
-- Before this, the first guest's % was locked onto the bill (0058) and every
-- later guest had to pay with it.
--
--   * order_payments.discount: the discount taken off that payment.
--   * _pay_order_items_impl takes this payment's % OR RM amount (capped at
--     the guest's items subtotal). No bill-wide %, no "must match" refusal.
--     It completes the bill through _complete_bill_if_all_paid (one copy).
--   * pay_order_items: 7-arg (no discount) and 8-arg (this payment's %) keep
--     their signatures and returns for old tablets; a 9-arg form adds
--     p_discount_amount and also returns the payment's discount.
--   * _complete_bill_if_all_paid: orders.discount = SUM(order_payments.discount),
--     total = SUM(order_payments.amount), subtotal = items, tax = the rest
--     (inclusive: inside the total, as before).
--   * move_order_items no longer copies orders.split_discount_pct.
--   * refund_order: a refunded item gives back what its own payment took for
--     it (that guest's discount and tax), not a share of the bill total.
--   * orders.split_discount_pct stays in place, unused.
--
-- REQUIRES: 0059, 0070. Idempotent. Apply BEFORE deploying the matching client.
-- ============================================================

ALTER TABLE public.order_payments ADD COLUMN IF NOT EXISTS discount NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE public.order_payments DROP CONSTRAINT IF EXISTS order_payments_discount_check;
ALTER TABLE public.order_payments ADD CONSTRAINT order_payments_discount_check CHECK (discount >= 0);

-- Open bills already part-paid at a 0058 bill %: record what those payments took off, so the
-- bill completes with the right discount. Only a payment whose amount is exactly what 0058
-- charged at that % (net, + exclusive tax) is touched: a later 0073 payment with no discount
-- was charged the full price, so it never matches and re-running changes nothing.
WITH legacy AS (
  SELECT p.id, p.amount, s.sub, round(s.sub * (1 - o.split_discount_pct / 100), 2) AS net,
         COALESCE(bs.tax_enabled AND bs.tax_rate > 0 AND NOT bs.tax_inclusive, false) AS excl,
         COALESCE(bs.tax_rate, 0) AS rate
    FROM public.order_payments p
    JOIN public.orders o ON o.id = p.order_id
    JOIN (SELECT payment_id, SUM(subtotal) AS sub FROM public.order_items
           WHERE payment_id IS NOT NULL GROUP BY payment_id) s ON s.payment_id = p.id
    LEFT JOIN public.branch_settings bs ON bs.branch_id = o.branch_id
   WHERE o.status = 'open' AND o.split_discount_pct > 0 AND p.discount = 0
)
UPDATE public.order_payments p
   SET discount = l.sub - l.net
  FROM legacy l
 WHERE p.id = l.id
   AND p.amount = CASE WHEN l.excl THEN round(l.net * (1 + l.rate / 100), 2) ELSE l.net END;

-- ── Completion: one copy, used by pay, void and move ─────────
CREATE OR REPLACE FUNCTION public._complete_bill_if_all_paid(p_order_id TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_order       orders%ROWTYPE;
  v_bill_number TEXT;
  v_group_id    TEXT;
  v_tax_enabled BOOLEAN := false;
  v_tax_rate    NUMERIC := 0;
  v_tax_incl    BOOLEAN := false;
  v_full_sub    NUMERIC := 0;
  v_collected   NUMERIC := 0;
  v_disc        NUMERIC := 0;
  v_pretax      NUMERIC := 0;
BEGIN
  SELECT * INTO v_order FROM orders WHERE id = p_order_id AND status = 'open' FOR UPDATE;
  IF NOT FOUND
     OR NOT EXISTS (SELECT 1 FROM order_payments WHERE order_id = p_order_id)
     OR NOT EXISTS (SELECT 1 FROM order_items WHERE order_id = p_order_id AND status IS DISTINCT FROM 'cancelled')
     OR EXISTS (SELECT 1 FROM order_items WHERE order_id = p_order_id
                  AND paid = false AND status IS DISTINCT FROM 'cancelled') THEN
    RETURN false;
  END IF;

  SELECT tax_enabled, tax_rate, tax_inclusive INTO v_tax_enabled, v_tax_rate, v_tax_incl
    FROM branch_settings WHERE branch_id = v_order.branch_id;

  IF v_order.bill_number IS NULL THEN
    v_bill_number := public.next_bill_number(v_order.branch_id, v_order.order_type);
  ELSE
    v_bill_number := v_order.bill_number;
  END IF;

  -- The total is exactly what was collected, so it always reconciles with order_payments.
  SELECT COALESCE(SUM(amount), 0), COALESCE(SUM(discount), 0) INTO v_collected, v_disc
    FROM order_payments WHERE order_id = p_order_id;
  SELECT COALESCE(SUM(subtotal), 0) INTO v_full_sub FROM order_items
    WHERE order_id = p_order_id AND status IS DISTINCT FROM 'cancelled';

  IF v_tax_enabled AND v_tax_rate > 0 AND v_tax_incl AND v_disc = 0 THEN
    -- inclusive, no discount: stored as before 0058 (net subtotal + tax = total)
    v_pretax := round(v_collected / (1 + v_tax_rate / 100), 2);
    UPDATE orders SET status='completed', completed_at=NOW(), payment_status='paid',
      payment_method='split', bill_number=v_bill_number,
      subtotal=v_pretax, tax=(v_collected - v_pretax), total=v_collected, discount=0
      WHERE id = p_order_id;
  ELSIF v_tax_enabled AND v_tax_rate > 0 AND v_tax_incl THEN
    -- inclusive, as pay_order: gross subtotal - discount = total, tax inside it
    UPDATE orders SET status='completed', completed_at=NOW(), payment_status='paid',
      payment_method='split', bill_number=v_bill_number,
      subtotal=v_full_sub, discount=v_disc, total=v_collected,
      tax=round(v_collected - v_collected / (1 + v_tax_rate / 100), 2)
      WHERE id = p_order_id;
  ELSE
    -- exclusive or no tax: subtotal - discount + tax = total
    UPDATE orders SET status='completed', completed_at=NOW(), payment_status='paid',
      payment_method='split', bill_number=v_bill_number,
      subtotal=v_full_sub, discount=v_disc, total=v_collected,
      tax=v_collected - (v_full_sub - v_disc)
      WHERE id = p_order_id;
  END IF;

  IF v_order.table_id IS NOT NULL THEN
    UPDATE tables SET status='available', current_order_id=NULL, ordering_enabled=false
      WHERE id = v_order.table_id;
    SELECT id INTO v_group_id FROM order_groups WHERE table_id = v_order.table_id AND status = 'active';
    IF v_group_id IS NOT NULL THEN
      UPDATE guest_sessions SET status='closed' WHERE group_id = v_group_id;
      UPDATE order_groups   SET status='closed', closed_at=NOW() WHERE id = v_group_id;
    END IF;
    UPDATE qr_sessions SET active=false, last_activity_at=NOW() WHERE table_id = v_order.table_id;
  END IF;
  RETURN true;
END; $$;
REVOKE ALL ON FUNCTION public._complete_bill_if_all_paid(TEXT) FROM PUBLIC, anon, authenticated;

-- ── Pay a guest's items, with that guest's own discount ──────
DROP FUNCTION IF EXISTS public._pay_order_items_impl(TEXT, TEXT[], TEXT, NUMERIC, TEXT, TEXT, TEXT, NUMERIC);

CREATE OR REPLACE FUNCTION public._pay_order_items_impl(
  p_order_id         TEXT,
  p_item_ids         TEXT[],
  p_method           TEXT,
  p_amount_received  NUMERIC,
  p_cashier_id       TEXT,
  p_cashier_name     TEXT,
  p_branch_id        TEXT,
  p_discount_pct     NUMERIC,
  p_discount_amount  NUMERIC
) RETURNS TABLE (payment_id TEXT, amount NUMERIC, discount NUMERIC, order_completed BOOLEAN, bill_number TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
  v_order       orders%ROWTYPE;
  v_sub         NUMERIC;
  v_disc        NUMERIC := 0;
  v_amount      NUMERIC;
  v_matched     INT;
  v_remaining   INT;
  v_payment_id  TEXT;
  v_bill_number TEXT := NULL;
  v_tax_enabled BOOLEAN := false;
  v_tax_rate    NUMERIC := 0;
  v_tax_incl    BOOLEAN := false;
BEGIN
  SELECT * INTO v_order FROM orders WHERE id = p_order_id AND branch_id = p_branch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found'; END IF;
  IF v_order.status <> 'open' THEN RAISE EXCEPTION 'This bill has already been paid'; END IF;
  IF p_item_ids IS NULL OR array_length(p_item_ids, 1) IS NULL THEN RAISE EXCEPTION 'No items selected'; END IF;
  IF p_discount_pct IS NOT NULL AND p_discount_amount IS NOT NULL THEN
    RAISE EXCEPTION 'Give a discount %% or an amount, not both';
  END IF;
  IF p_discount_pct IS NOT NULL AND (p_discount_pct < 0 OR p_discount_pct > 100) THEN
    RAISE EXCEPTION 'Discount must be between 0 and 100%%';
  END IF;
  IF p_discount_amount IS NOT NULL AND p_discount_amount < 0 THEN
    RAISE EXCEPTION 'Discount cannot be negative';
  END IF;

  SELECT COALESCE(SUM(subtotal), 0), COUNT(*)
    INTO v_sub, v_matched
    FROM order_items
    WHERE order_id = p_order_id AND id = ANY(p_item_ids)
      AND paid = false AND status IS DISTINCT FROM 'cancelled';

  IF v_matched <> array_length(p_item_ids, 1) THEN
    RAISE EXCEPTION 'One or more selected items are no longer available to pay (already paid, voided, or not on this order)';
  END IF;
  IF v_sub <= 0 THEN RAISE EXCEPTION 'Nothing to pay'; END IF;

  -- % as 0058 worked it (net rounded, discount = the rest); RM capped at this guest's items.
  IF p_discount_pct IS NOT NULL THEN
    v_disc := v_sub - round(v_sub * (1 - round(p_discount_pct, 2) / 100), 2);
  ELSIF p_discount_amount IS NOT NULL THEN
    v_disc := LEAST(round(p_discount_amount, 2), v_sub);
  END IF;
  v_amount := v_sub - v_disc;

  SELECT tax_enabled, tax_rate, tax_inclusive INTO v_tax_enabled, v_tax_rate, v_tax_incl
    FROM branch_settings WHERE branch_id = p_branch_id;
  IF v_tax_enabled AND v_tax_rate > 0 AND NOT v_tax_incl THEN
    v_amount := round(v_amount * (1 + v_tax_rate / 100), 2);
  END IF;

  IF p_method = 'cash' AND p_amount_received IS NOT NULL AND p_amount_received < v_amount THEN
    RAISE EXCEPTION 'Amount received is less than the amount due';
  END IF;

  v_payment_id := 'opay-' || substr(md5(random()::text || clock_timestamp()::text), 1, 20);

  UPDATE order_items SET paid = true, paid_at = NOW(), payment_id = v_payment_id
    WHERE order_id = p_order_id AND id = ANY(p_item_ids);

  INSERT INTO order_payments (id, order_id, amount, discount, method, item_ids, cashier_id, cashier_name, branch_id)
    VALUES (v_payment_id, p_order_id, v_amount, v_disc, p_method, to_jsonb(p_item_ids), p_cashier_id, p_cashier_name, p_branch_id);

  SELECT COUNT(*) INTO v_remaining
    FROM order_items WHERE order_id = p_order_id AND paid = false AND status IS DISTINCT FROM 'cancelled';

  IF v_remaining = 0 THEN
    PERFORM public._complete_bill_if_all_paid(p_order_id);
    SELECT o.bill_number INTO v_bill_number FROM orders o WHERE o.id = p_order_id;
  END IF;

  RETURN QUERY SELECT v_payment_id, v_amount, v_disc, (v_remaining = 0), v_bill_number;
END; $$;
REVOKE ALL ON FUNCTION public._pay_order_items_impl(TEXT, TEXT[], TEXT, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;

-- ── Wrappers ─────────────────────────────────────────────────
-- 7-arg: old app versions, no discount.
CREATE OR REPLACE FUNCTION public.pay_order_items(
  p_order_id TEXT, p_item_ids TEXT[], p_method TEXT, p_amount_received NUMERIC,
  p_cashier_id TEXT, p_cashier_name TEXT, p_branch_id TEXT
) RETURNS TABLE (payment_id TEXT, amount NUMERIC, order_completed BOOLEAN, bill_number TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);
  RETURN QUERY SELECT r.payment_id, r.amount, r.order_completed, r.bill_number FROM public._pay_order_items_impl(
    p_order_id, p_item_ids, p_method, p_amount_received, p_cashier_id, p_cashier_name, p_branch_id, NULL, NULL) r;
END; $$;

-- 8-arg: 0058 tablets; p_discount_pct is now this payment's % (they send the same one for every guest).
CREATE OR REPLACE FUNCTION public.pay_order_items(
  p_order_id TEXT, p_item_ids TEXT[], p_method TEXT, p_amount_received NUMERIC,
  p_cashier_id TEXT, p_cashier_name TEXT, p_branch_id TEXT, p_discount_pct NUMERIC
) RETURNS TABLE (payment_id TEXT, amount NUMERIC, order_completed BOOLEAN, bill_number TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);
  RETURN QUERY SELECT r.payment_id, r.amount, r.order_completed, r.bill_number FROM public._pay_order_items_impl(
    p_order_id, p_item_ids, p_method, p_amount_received, p_cashier_id, p_cashier_name, p_branch_id, p_discount_pct, NULL) r;
END; $$;

-- 9-arg: this guest's % or RM amount (one of them, or neither); also returns the discount taken.
-- Never give p_discount_amount (or p_discount_pct) a DEFAULT: an 8-key call from an old tablet
-- would then match both this and the 8-arg form and PostgREST refuses it as ambiguous (PGRST203).
CREATE OR REPLACE FUNCTION public.pay_order_items(
  p_order_id TEXT, p_item_ids TEXT[], p_method TEXT, p_amount_received NUMERIC,
  p_cashier_id TEXT, p_cashier_name TEXT, p_branch_id TEXT, p_discount_pct NUMERIC, p_discount_amount NUMERIC
) RETURNS TABLE (payment_id TEXT, amount NUMERIC, discount NUMERIC, order_completed BOOLEAN, bill_number TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);
  RETURN QUERY SELECT * FROM public._pay_order_items_impl(
    p_order_id, p_item_ids, p_method, p_amount_received, p_cashier_id, p_cashier_name, p_branch_id,
    p_discount_pct, p_discount_amount);
END; $$;

REVOKE ALL ON FUNCTION public.pay_order_items(TEXT, TEXT[], TEXT, NUMERIC, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.pay_order_items(TEXT, TEXT[], TEXT, NUMERIC, TEXT, TEXT, TEXT, NUMERIC) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.pay_order_items(TEXT, TEXT[], TEXT, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pay_order_items(TEXT, TEXT[], TEXT, NUMERIC, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pay_order_items(TEXT, TEXT[], TEXT, NUMERIC, TEXT, TEXT, TEXT, NUMERIC) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pay_order_items(TEXT, TEXT[], TEXT, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, NUMERIC) TO authenticated;

-- ── move_order_items: 0070 body, without the split % copy ────
CREATE OR REPLACE FUNCTION public.move_order_items(
  p_branch_id TEXT, p_order_id TEXT, p_item_ids TEXT[], p_to_table_id TEXT, p_actor_name TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
  v_from        orders%ROWTYPE;
  v_to          tables%ROWTYPE;
  v_new         TEXT;
  v_wanted      INT;
  v_moved       INT;
  v_left_live   INT;
  v_sub         NUMERIC;
  v_done        BOOLEAN := false;
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);
  p_item_ids := array_remove(p_item_ids, NULL); -- a NULL would make NOT (id = ANY(..)) NULL below

  -- Target table first, then the bill: the same lock order as move_order_to_table.
  SELECT * INTO v_to FROM tables WHERE id = p_to_table_id AND branch_id = p_branch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Target table not found'; END IF;
  IF v_to.status <> 'available' THEN RAISE EXCEPTION 'That table is not free any more — pick another one'; END IF;

  SELECT * INTO v_from FROM orders WHERE id = p_order_id AND branch_id = p_branch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found'; END IF;
  IF v_from.status <> 'open' THEN RAISE EXCEPTION 'Only an open bill can be moved'; END IF;
  IF v_from.table_id = p_to_table_id THEN RAISE EXCEPTION 'The items are already at that table'; END IF;
  IF v_from.payment_status = 'pending_verification' THEN
    RAISE EXCEPTION 'A bill waiting for an online payment check cannot be split';
  END IF;

  SELECT COUNT(DISTINCT x) INTO v_wanted FROM unnest(p_item_ids) x;
  IF COALESCE(v_wanted, 0) = 0 THEN RAISE EXCEPTION 'Tick at least one item to move'; END IF;
  IF (SELECT COUNT(*) FROM order_items WHERE order_id = p_order_id AND id = ANY(p_item_ids)
        AND NOT paid AND status IS DISTINCT FROM 'cancelled') <> v_wanted THEN
    RAISE EXCEPTION 'One or more ticked items were already paid, cancelled or are not on this bill';
  END IF;
  SELECT COUNT(*) INTO v_left_live FROM order_items
    WHERE order_id = p_order_id AND NOT (id = ANY(p_item_ids)) AND status IS DISTINCT FROM 'cancelled';
  IF v_left_live = 0 THEN
    RAISE EXCEPTION 'All items are ticked — use Move Table to move the whole table';
  END IF;

  -- The new bill, as guest_submit opens one (dine-in: bill number at payment). No discount carries over (0073).
  v_new := 'order-' || substr(public._random_token(), 1, 24);
  INSERT INTO orders(id, table_id, table_number, status, order_type, branch_id, waiters, subtotal, tax, total)
    VALUES (v_new, p_to_table_id, v_to.number, 'open', 'dine-in', p_branch_id,
            CASE WHEN jsonb_typeof(v_from.waiters) = 'array' THEN v_from.waiters ELSE '[]'::jsonb END, 0, 0, 0);

  UPDATE order_items SET order_id = v_new WHERE order_id = p_order_id AND id = ANY(p_item_ids);
  GET DIAGNOSTICS v_moved = ROW_COUNT;

  SELECT COALESCE(SUM(subtotal), 0) INTO v_sub FROM order_items
    WHERE order_id = v_new AND status IS DISTINCT FROM 'cancelled';
  UPDATE orders SET subtotal = v_sub, tax = 0, total = v_sub WHERE id = v_new;
  SELECT COALESCE(SUM(subtotal), 0) INTO v_sub FROM order_items
    WHERE order_id = p_order_id AND status IS DISTINCT FROM 'cancelled';
  UPDATE orders SET subtotal = v_sub, tax = 0, total = v_sub WHERE id = p_order_id;

  UPDATE tables SET status = 'occupied', current_order_id = v_new WHERE id = p_to_table_id;

  -- Only paid items left: complete the old bill as the last split payment does.
  v_done := public._complete_bill_if_all_paid(p_order_id);

  INSERT INTO audit_logs(id, action, entity, entity_id, user_id, user_name, branch_id, details)
    VALUES ('aud-' || substr(public._random_token(), 1, 20), 'order.items_moved', 'order', v_new,
            NULL, left(p_actor_name, 100), p_branch_id,
            jsonb_build_object('from', p_order_id, 'from_table', v_from.table_number, 'to_table', v_to.number,
                               'items', to_jsonb(p_item_ids), 'from_completed', v_done));

  RETURN jsonb_build_object('new_order_id', v_new, 'moved_items', v_moved, 'from_completed', v_done);
END; $$;

REVOKE ALL ON FUNCTION public.move_order_items(TEXT, TEXT, TEXT[], TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.move_order_items(TEXT, TEXT, TEXT[], TEXT, TEXT) TO authenticated;

-- ── refund_order: 0059 body; a part refund prices each item by the payment that took it ──
-- 0059 gave each item a share of orders.total by subtotal, i.e. the bill's AVERAGE discount.
-- With per-guest discounts that over-refunds a discounted guest's item and under-refunds
-- the others. An item paid by item (order_payments.item_ids lists it) now gives back
-- payment.amount * item / that payment's items; whole-bill items (pay_order, item_ids '[]')
-- keep the 0059 share. The last refund still takes exactly what is left of the total.
CREATE OR REPLACE FUNCTION public.refund_order(
  p_branch_id TEXT, p_order_id TEXT, p_item_ids TEXT[], p_method TEXT, p_reason TEXT,
  p_actor_id TEXT, p_actor_name TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_order  orders%ROWTYPE;
  v_reason TEXT := btrim(COALESCE(p_reason, ''));
  v_ids    TEXT[];
  v_sel    NUMERIC;
  v_all    NUMERIC;
  v_prev   NUMERIC;
  v_amount NUMERIC;
  v_id     TEXT;
  v_acct   TEXT;
  v_charged NUMERIC;
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);

  SELECT * INTO v_order FROM orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR v_order.status IS DISTINCT FROM 'completed' OR v_order.branch_id IS DISTINCT FROM p_branch_id THEN
    RAISE EXCEPTION 'Only a paid bill can be refunded';
  END IF;
  IF p_method IS NULL OR p_method NOT IN ('cash', 'card', 'qr', 'account') THEN
    RAISE EXCEPTION 'Invalid refund method';
  END IF;
  IF length(v_reason) NOT BETWEEN 1 AND 300 THEN
    RAISE EXCEPTION 'A reason (up to 300 characters) is required';
  END IF;

  IF p_item_ids IS NULL OR cardinality(p_item_ids) = 0 THEN
    SELECT COALESCE(array_agg(oi.id), '{}') INTO v_ids FROM order_items oi
     WHERE oi.order_id = p_order_id AND oi.status IS DISTINCT FROM 'cancelled' AND oi.refund_id IS NULL;
  ELSE
    SELECT array_agg(DISTINCT x) INTO v_ids FROM unnest(p_item_ids) x;
    IF EXISTS (SELECT 1 FROM unnest(v_ids) x WHERE NOT EXISTS (
         SELECT 1 FROM order_items oi WHERE oi.id = x AND oi.order_id = p_order_id AND oi.status IS DISTINCT FROM 'cancelled')) THEN
      RAISE EXCEPTION 'This item is not on this bill';
    END IF;
    IF EXISTS (SELECT 1 FROM order_items oi WHERE oi.id = ANY(v_ids) AND oi.refund_id IS NOT NULL) THEN
      RAISE EXCEPTION 'This item was already refunded';
    END IF;
  END IF;

  SELECT COALESCE(SUM(amount), 0) INTO v_prev FROM refunds WHERE order_id = p_order_id;
  IF NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = p_order_id AND oi.status IS DISTINCT FROM 'cancelled'
                   AND oi.refund_id IS NULL AND NOT (oi.id = ANY(v_ids))) THEN
    v_amount := v_order.total - v_prev;            -- last refund: refunds add up exactly to what was paid
  ELSE
    SELECT COALESCE(SUM(subtotal), 0) INTO v_all
      FROM order_items WHERE order_id = p_order_id AND status IS DISTINCT FROM 'cancelled';
    SELECT round(COALESCE(SUM(CASE WHEN p.id IS NOT NULL THEN p.amount * oi.subtotal / NULLIF(ps.sub, 0)
                                   ELSE v_order.total * oi.subtotal / NULLIF(v_all, 0) END), 0), 2)
      INTO v_sel
      FROM order_items oi
      LEFT JOIN order_payments p ON p.id = oi.payment_id AND p.order_id = p_order_id AND p.item_ids ? oi.id
      LEFT JOIN LATERAL (SELECT SUM(x.subtotal) AS sub FROM order_items x
                          WHERE x.payment_id = p.id AND x.status IS DISTINCT FROM 'cancelled') ps ON true
     WHERE oi.order_id = p_order_id AND oi.id = ANY(v_ids);
    v_amount := LEAST(v_sel, v_order.total - v_prev);
  END IF;
  IF v_amount IS NULL OR v_amount <= 0 THEN RAISE EXCEPTION 'Nothing left to refund'; END IF;

  IF p_method = 'account' THEN       -- pay_order allows one account per bill
    SELECT e.account_id, SUM(e.amount) INTO v_acct, v_charged FROM debt_entries e
     WHERE e.order_id = p_order_id AND e.branch_id = p_branch_id AND e.kind = 'charge'
     GROUP BY e.account_id LIMIT 1;
    IF v_acct IS NULL THEN
      RAISE EXCEPTION 'This bill was not charged to a customer account — choose cash, card or QR';
    END IF;
    IF v_amount > v_charged - (SELECT COALESCE(SUM(r.amount), 0) FROM refunds r
                               WHERE r.order_id = p_order_id AND r.method = 'account') + 0.005 THEN
      RAISE EXCEPTION 'The refund is more than is left on the customer account for this bill — refund the rest by cash, card or QR';
    END IF;
  END IF;

  v_id := 'ref-' || substr(public._random_token(), 1, 20);
  INSERT INTO refunds(id, branch_id, order_id, item_ids, amount, method, reason, refunded_by_id, refunded_by_name)
  VALUES (v_id, p_branch_id, p_order_id, v_ids, v_amount, p_method, v_reason, p_actor_id, p_actor_name);
  UPDATE order_items SET refund_id = v_id WHERE id = ANY(v_ids);
  IF v_acct IS NOT NULL THEN         -- a negative adjustment lowers the balance (see 0036 _debt_balance)
    INSERT INTO debt_entries (branch_id, account_id, kind, amount, order_id, note, created_by, created_by_name)
    VALUES (p_branch_id, v_acct, 'adjustment', -v_amount, p_order_id,
            'Refund bill ' || COALESCE(v_order.bill_number, '?'), p_actor_id, p_actor_name);
  END IF;

  RETURN jsonb_build_object('refund_id', v_id, 'amount', v_amount, 'item_ids', to_jsonb(v_ids));
END; $$;
REVOKE ALL ON FUNCTION public.refund_order(TEXT, TEXT, TEXT[], TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refund_order(TEXT, TEXT, TEXT[], TEXT, TEXT, TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ============================================================
-- ROLLBACK (manual): re-run 0058's _pay_order_items_impl + wrappers, 0070's
-- _complete_bill_if_all_paid + move_order_items, and 0059's refund_order; then
-- DROP FUNCTION public.pay_order_items(TEXT, TEXT[], TEXT, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, NUMERIC);
-- DROP FUNCTION public._pay_order_items_impl(TEXT, TEXT[], TEXT, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, NUMERIC);
-- ALTER TABLE public.order_payments DROP COLUMN discount;
-- ============================================================
