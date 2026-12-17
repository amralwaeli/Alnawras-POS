-- ============================================================
-- 0084_bank_payments.sql
--
-- 'bank' becomes a way to pay a bill and to give a refund, next to cash, card,
-- qr and account. Stored like qr: order_payments.method 'bank',
-- orders.payment_method 'BANK'.
--
--   * refunds.method CHECK and refund_order (0073 body): + 'bank'.
--   * pay_order, 8-arg (0071 body): + 'bank'. The 9-arg form (0079) calls it.
--   * pay_order_items (0073) has no method list, so it needs no change.
--   * Nothing else changes: the two bodies differ from 0071 / 0073 only in the
--     method list and in the messages that name the methods.
--   * Reports add up by whatever method is stored; expected cash counts 'cash' only.
--
-- It only allows more, so it is safe before the matching client is live, and
-- must be applied BEFORE it (whole and mixed bank payments are refused until then).
-- REQUIRES: 0071, 0073. Idempotent.
-- ============================================================

ALTER TABLE public.refunds DROP CONSTRAINT IF EXISTS refunds_method_check;
ALTER TABLE public.refunds ADD CONSTRAINT refunds_method_check
  CHECK (method IN ('cash', 'card', 'qr', 'bank', 'account'));

-- ── pay_order: 0071 body + 'bank' ──
CREATE OR REPLACE FUNCTION public.pay_order(
  p_order_id      TEXT,
  p_branch_id     TEXT,
  p_payments      JSONB,              -- [{"method":"cash","amount":12.5}, …]; one entry may omit amount = the whole total
  p_discount      NUMERIC,            -- the till's discount (presets), before loyalty
  p_cashier_id    TEXT,
  p_cashier_name  TEXT,
  p_customer_id   UUID DEFAULT NULL,  -- loyalty customer, if linked
  p_redeem_points INT  DEFAULT 0
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
  v_order     orders%ROWTYPE;
  v_set       branch_settings%ROWTYPE;
  v_loyal     JSONB;
  v_subtotal  NUMERIC;
  v_redeem_v  NUMERIC := 0;
  v_discount  NUMERIC;
  v_net       NUMERIC;
  v_tax       NUMERIC := 0;
  v_total     NUMERIC;
  v_pay       JSONB;
  v_paid_sum  NUMERIC := 0;
  v_lines     INT;
  v_bill      TEXT;
  v_summary   TEXT;
  v_first_pay TEXT;
  v_pay_id    TEXT;
  v_earned    INT := 0;
  v_accounts  INT := 0;
  v_acct_pct  NUMERIC := 0;           -- 0071: staff/student account discount
  v_others    NUMERIC;
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);

  SELECT * INTO v_order FROM orders WHERE id = p_order_id AND branch_id = p_branch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found'; END IF;
  IF v_order.status <> 'open' THEN RAISE EXCEPTION 'This bill has already been paid'; END IF;
  IF EXISTS (SELECT 1 FROM order_items WHERE order_id = p_order_id AND paid AND status IS DISTINCT FROM 'cancelled') THEN
    RAISE EXCEPTION 'This bill is partly paid by item — continue paying by item';
  END IF;

  SELECT COALESCE(SUM(subtotal), 0) INTO v_subtotal
    FROM order_items WHERE order_id = p_order_id AND branch_id = p_branch_id AND status IS DISTINCT FROM 'cancelled';
  IF v_subtotal <= 0 THEN RAISE EXCEPTION 'Nothing to pay on this bill'; END IF;

  SELECT * INTO v_set FROM branch_settings WHERE branch_id = p_branch_id;
  v_loyal := COALESCE(v_set.loyalty, '{}'::jsonb);

  -- 0071: the account's kind decides the discount (an unknown account is refused when charged).
  IF jsonb_typeof(p_payments) = 'array' THEN
    SELECT public.debt_account_discount_pct(a.kind) INTO v_acct_pct
      FROM jsonb_array_elements(p_payments) e JOIN debt_accounts a ON a.id = e->>'account_id' AND a.branch_id = p_branch_id
     WHERE e->>'method' = 'account' LIMIT 1;
    v_acct_pct := COALESCE(v_acct_pct, 0);
  END IF;

  -- Loyalty redemption: in this transaction, or not at all. Not on an account-discount bill (one discount only).
  IF COALESCE(p_redeem_points, 0) > 0 AND v_acct_pct > 0 THEN
    p_redeem_points := 0;
  END IF;
  IF COALESCE(p_redeem_points, 0) > 0 THEN
    IF p_customer_id IS NULL THEN RAISE EXCEPTION 'Link a customer to redeem points'; END IF;
    IF NOT COALESCE((v_loyal->>'enabled')::boolean, true) THEN RAISE EXCEPTION 'Loyalty is switched off'; END IF;
    IF p_redeem_points < COALESCE((v_loyal->>'minimumRedemption')::int, 100) THEN
      RAISE EXCEPTION 'Need at least % points to redeem', COALESCE((v_loyal->>'minimumRedemption')::int, 100);
    END IF;
    PERFORM public._assert_customer_branch(p_customer_id, p_branch_id);
    IF NOT public._redeem_loyalty_points_impl(p_customer_id, p_order_id, p_redeem_points, p_branch_id) THEN
      RAISE EXCEPTION 'The customer does not have enough points';
    END IF;
    v_redeem_v := round(p_redeem_points::numeric / GREATEST(COALESCE((v_loyal->>'redemptionRate')::numeric, 100), 0.0001), 2);
  END IF;

  IF v_acct_pct > 0 THEN
    v_discount := round(v_subtotal * v_acct_pct / 100, 2);   -- replaces the till's discount
  ELSE
    v_discount := LEAST(v_subtotal, round(GREATEST(COALESCE(p_discount, 0), 0) + v_redeem_v, 2));
  END IF;
  v_net      := v_subtotal - v_discount;
  IF COALESCE(v_set.tax_enabled, false) AND COALESCE(v_set.tax_rate, 0) > 0 AND v_net > 0 THEN
    v_tax := round(CASE WHEN v_set.tax_inclusive THEN v_net - v_net / (1 + v_set.tax_rate / 100)
                        ELSE v_net * v_set.tax_rate / 100 END, 2);
  END IF;
  v_total := CASE WHEN COALESCE(v_set.tax_inclusive, false) THEN v_net ELSE v_net + v_tax END;

  -- Payments must add up to the server's total. A fully discounted bill (total 0)
  -- closes with no payment rows.
  IF v_total > 0 THEN
  IF p_payments IS NULL OR jsonb_typeof(p_payments) <> 'array' THEN RAISE EXCEPTION 'No payment given'; END IF;
  v_lines := jsonb_array_length(p_payments);
  IF v_lines NOT BETWEEN 1 AND 3 THEN RAISE EXCEPTION 'Use one to three payment methods'; END IF;
  IF v_lines = 1 AND (p_payments->0->'amount' IS NULL OR jsonb_typeof(p_payments->0->'amount') = 'null') THEN
    p_payments := jsonb_build_array((p_payments->0) || jsonb_build_object('amount', v_total));  -- keeps account_id
  END IF;
  -- 0071: the account pays what the other methods leave of the discounted total,
  -- whatever amount the tablet sent (old apps send the undiscounted one).
  IF v_acct_pct > 0 THEN
    SELECT COALESCE(SUM((e->>'amount')::numeric), 0) INTO v_others
      FROM jsonb_array_elements(p_payments) e WHERE e->>'method' IS DISTINCT FROM 'account';
    IF v_others > v_total - 0.01 THEN
      RAISE EXCEPTION 'With the account discount the bill is only % — put less on cash, card, QR or bank', v_total;
    END IF;
    SELECT jsonb_agg(CASE WHEN x.e->>'method' = 'account'
                          THEN x.e || jsonb_build_object('amount', round(v_total - v_others, 2)) ELSE x.e END ORDER BY x.ord)
      INTO p_payments FROM jsonb_array_elements(p_payments) WITH ORDINALITY x(e, ord);
  END IF;
  FOR v_pay IN SELECT * FROM jsonb_array_elements(p_payments) LOOP
    IF (v_pay->>'method') NOT IN ('cash', 'card', 'qr', 'bank', 'account') THEN RAISE EXCEPTION 'Unknown payment method %', v_pay->>'method'; END IF;
    IF v_pay->>'method' = 'account' THEN
      v_accounts := v_accounts + 1;
      IF v_accounts > 1 THEN RAISE EXCEPTION 'Only one customer account per bill'; END IF;
      IF NULLIF(v_pay->>'account_id', '') IS NULL THEN RAISE EXCEPTION 'Choose the customer account'; END IF;
    END IF;
    IF COALESCE((v_pay->>'amount')::numeric, 0) <= 0 THEN RAISE EXCEPTION 'Each payment must be more than zero'; END IF;
    v_paid_sum := v_paid_sum + (v_pay->>'amount')::numeric;
  END LOOP;
  IF abs(v_paid_sum - v_total) > 0.005 THEN
    RAISE EXCEPTION 'Payments add up to % but the bill is %', round(v_paid_sum, 2), v_total;
  END IF;
  END IF;

  v_bill := COALESCE(v_order.bill_number, public._next_bill_number(p_branch_id, v_order.order_type));
  SELECT CASE WHEN v_total = 0 THEN 'NO CHARGE' WHEN v_lines = 1 THEN upper(p_payments->0->>'method')
              ELSE string_agg(upper(e->>'method') || ' ' || to_char((e->>'amount')::numeric, 'FM999999990.00'), ' + ') END
    INTO v_summary FROM jsonb_array_elements(p_payments) e;

  FOR v_pay IN SELECT * FROM jsonb_array_elements(CASE WHEN v_total > 0 THEN p_payments ELSE '[]'::jsonb END) LOOP
    v_pay_id := 'opay-' || substr(public._random_token(), 1, 20);
    v_first_pay := COALESCE(v_first_pay, v_pay_id);
    INSERT INTO order_payments (id, order_id, amount, method, item_ids, cashier_id, cashier_name, branch_id)
      VALUES (v_pay_id, p_order_id, round((v_pay->>'amount')::numeric, 2), v_pay->>'method', '[]'::jsonb,
              p_cashier_id, p_cashier_name, p_branch_id);
    IF v_pay->>'method' = 'account' THEN
      PERFORM public._charge_debt_account(p_branch_id, v_pay->>'account_id', round((v_pay->>'amount')::numeric, 2),
                                          p_order_id, v_bill, p_cashier_id, p_cashier_name);
    END IF;
  END LOOP;

  UPDATE order_items SET paid = true, paid_at = NOW(), payment_id = v_first_pay
    WHERE order_id = p_order_id AND status IS DISTINCT FROM 'cancelled';

  UPDATE orders SET status = 'completed', completed_at = NOW(), payment_status = 'paid',
         payment_method = v_summary, bill_number = v_bill,
         subtotal = v_subtotal, discount = v_discount, tax = v_tax, total = v_total,
         pickup_status = CASE WHEN order_type = 'pickup' THEN 'picked' ELSE pickup_status END
    WHERE id = p_order_id;              -- the 0029 trigger closes the table's guest party

  IF v_order.table_id IS NOT NULL THEN
    UPDATE tables SET status = 'available', current_order_id = NULL, ordering_enabled = false, needs_waiter = false
      WHERE id = v_order.table_id AND branch_id = p_branch_id;
    UPDATE qr_sessions SET active = false, last_activity_at = NOW() WHERE table_id = v_order.table_id;
  END IF;
  IF v_order.order_type = 'pickup' THEN
    UPDATE pickup_tokens SET active = false, status = 'completed' WHERE order_id = p_order_id;
  END IF;

  IF p_customer_id IS NOT NULL AND COALESCE((v_loyal->>'enabled')::boolean, true) THEN
    PERFORM public._assert_customer_branch(p_customer_id, p_branch_id);
    v_earned := floor(v_total * COALESCE((v_loyal->>'pointsPerDollar')::numeric, 1))::int;
    IF v_earned > 0 THEN
      PERFORM public._earn_loyalty_points_impl(p_customer_id, p_order_id, v_earned, v_total, p_branch_id);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'bill_number', v_bill, 'payment_summary', v_summary,
    'subtotal', v_subtotal, 'discount', v_discount, 'tax', v_tax, 'total', v_total,
    'points_redeemed', COALESCE(p_redeem_points, 0), 'points_earned', v_earned,
    'account_discount_pct', v_acct_pct);
END; $$;
REVOKE ALL ON FUNCTION public.pay_order(TEXT, TEXT, JSONB, NUMERIC, TEXT, TEXT, UUID, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pay_order(TEXT, TEXT, JSONB, NUMERIC, TEXT, TEXT, UUID, INT) TO authenticated;

-- ── refund_order: 0073 body + 'bank' ──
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
  IF p_method IS NULL OR p_method NOT IN ('cash', 'card', 'qr', 'bank', 'account') THEN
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
      RAISE EXCEPTION 'This bill was not charged to a customer account — choose cash, card, QR or bank';
    END IF;
    IF v_amount > v_charged - (SELECT COALESCE(SUM(r.amount), 0) FROM refunds r
                               WHERE r.order_id = p_order_id AND r.method = 'account') + 0.005 THEN
      RAISE EXCEPTION 'The refund is more than is left on the customer account for this bill — refund the rest by cash, card, QR or bank';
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
-- ROLLBACK (manual): re-run 0071's pay_order and 0073's refund_order, then (only
-- while no refund used 'bank') put back the CHECK without it:
--   ALTER TABLE public.refunds DROP CONSTRAINT refunds_method_check;
--   ALTER TABLE public.refunds ADD CONSTRAINT refunds_method_check
--     CHECK (method IN ('cash', 'card', 'qr', 'account'));
-- ============================================================
