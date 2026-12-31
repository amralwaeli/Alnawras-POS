-- ============================================================
-- 0086_free_bills.sql
--
-- A bill whose items are all free (price 0.00) could not be closed: pay_order
-- refused it as 'Nothing to pay', so its table stayed occupied.
--
-- Only for a branch whose branches.enabled_features has "pilot": true. Without
-- the key, or with false, both functions answer exactly as before. The switch
-- is read only when the amount is 0, so other payments run nothing new.
--
--   * pay_order, 8-arg (0084 body): a bill with at least one active item and a
--     subtotal of 0 closes as a fully discounted one already does: payment
--     method 'NO CHARGE', no order_payments row. A bill with no active item is
--     still refused. Points are not redeemed on a free bill.
--     The 9-arg form (0079) and pickup_mark_picked (0081) call it.
--   * _pay_order_items_impl (0073 body): free items can be paid by item. This
--     writes an order_payments row of 0, as a 100% discount for one guest
--     already does: _complete_bill_if_all_paid needs a payment row to close the
--     bill, and sums, reports and refunds are not changed by a 0.
--   * Bills and selections above 0 are charged exactly as before.
--
-- Works with the app versions already in use.
-- REQUIRES: 0073, 0084. Idempotent.
-- ============================================================

-- ── pay_order: 0084 body + free bills ──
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
  IF v_subtotal <= 0 THEN   -- 0086: a 'pilot' branch closes a bill whose active items are all free, below, as NO CHARGE
    IF v_subtotal < 0
       OR NOT EXISTS (SELECT 1 FROM branches b WHERE b.id = p_branch_id AND b.enabled_features->>'pilot' = 'true')
       OR NOT EXISTS (SELECT 1 FROM order_items WHERE order_id = p_order_id AND branch_id = p_branch_id AND status IS DISTINCT FROM 'cancelled') THEN
      RAISE EXCEPTION 'Nothing to pay on this bill';
    END IF;
  END IF;

  SELECT * INTO v_set FROM branch_settings WHERE branch_id = p_branch_id;
  v_loyal := COALESCE(v_set.loyalty, '{}'::jsonb);

  -- 0071: the account's kind decides the discount (an unknown account is refused when charged).
  IF jsonb_typeof(p_payments) = 'array' THEN
    SELECT public.debt_account_discount_pct(a.kind) INTO v_acct_pct
      FROM jsonb_array_elements(p_payments) e JOIN debt_accounts a ON a.id = e->>'account_id' AND a.branch_id = p_branch_id
     WHERE e->>'method' = 'account' LIMIT 1;
    v_acct_pct := COALESCE(v_acct_pct, 0);
  END IF;

  -- Loyalty redemption: in this transaction, or not at all. Not on an account-discount bill (one discount only),
  -- nor on a free bill (0086: the points would buy nothing).
  IF COALESCE(p_redeem_points, 0) > 0 AND (v_acct_pct > 0 OR v_subtotal = 0) THEN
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

-- ── _pay_order_items_impl: 0073 body + free items ──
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
  IF v_sub <= 0 THEN   -- 0086: a 'pilot' branch may pay for free items
    IF v_sub < 0
       OR NOT EXISTS (SELECT 1 FROM branches b WHERE b.id = p_branch_id AND b.enabled_features->>'pilot' = 'true') THEN
      RAISE EXCEPTION 'Nothing to pay';
    END IF;
  END IF;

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

NOTIFY pgrst, 'reload schema';

-- ============================================================
-- ROLLBACK (manual): re-run 0084's pay_order and 0073's _pay_order_items_impl.
-- ============================================================
