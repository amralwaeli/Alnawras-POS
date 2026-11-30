-- ============================================================
-- 0071_debt_account_kinds.sql
--
-- A customer debt account has a kind: normal, staff (50% off) or student (10% off).
--  * debt_accounts.kind; the percentages live only in debt_account_discount_pct().
--  * pay_order: a bill charged to a staff/student account gets that percentage
--    of the items' subtotal as its ONLY discount — it replaces the till's
--    discount (presets, manual, loyalty). No points are redeemed on such a bill.
--    The server works out the amount; the account line is set to
--    total - (cash/card/QR lines), so old tablets that send the undiscounted
--    amount still pay the discounted bill.
--  * Split-by-item (pay_order_items) cannot charge an account (cash/card/QR
--    only), so it is unchanged.
--  * debt_account_summary() also returns kind (old apps ignore it).
-- Same pay_order signature. REQUIRES: 0036, 0038. Idempotent.
-- ============================================================

ALTER TABLE debt_accounts ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'normal';
ALTER TABLE debt_accounts DROP CONSTRAINT IF EXISTS debt_accounts_kind_check;
ALTER TABLE debt_accounts ADD CONSTRAINT debt_accounts_kind_check CHECK (kind IN ('normal', 'staff', 'student'));

-- The one place the percentages live (the app mirrors them in DebtController.ts).
CREATE OR REPLACE FUNCTION public.debt_account_discount_pct(p_kind TEXT)
RETURNS NUMERIC LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_kind WHEN 'staff' THEN 50 WHEN 'student' THEN 10 ELSE 0 END::numeric;
$$;
REVOKE ALL ON FUNCTION public.debt_account_discount_pct(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.debt_account_discount_pct(TEXT) TO authenticated;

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
      RAISE EXCEPTION 'With the account discount the bill is only % — put less on cash, card or QR', v_total;
    END IF;
    SELECT jsonb_agg(CASE WHEN x.e->>'method' = 'account'
                          THEN x.e || jsonb_build_object('amount', round(v_total - v_others, 2)) ELSE x.e END ORDER BY x.ord)
      INTO p_payments FROM jsonb_array_elements(p_payments) WITH ORDINALITY x(e, ord);
  END IF;
  FOR v_pay IN SELECT * FROM jsonb_array_elements(p_payments) LOOP
    IF (v_pay->>'method') NOT IN ('cash', 'card', 'qr', 'account') THEN RAISE EXCEPTION 'Unknown payment method %', v_pay->>'method'; END IF;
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

-- 0038's summary + kind (a new OUT column needs DROP; same args, same grants).
DROP FUNCTION IF EXISTS public.debt_account_summary(TEXT, TEXT);
CREATE FUNCTION public.debt_account_summary(p_branch_id TEXT, p_tz TEXT DEFAULT 'Asia/Kuala_Lumpur')
RETURNS TABLE (
  id TEXT, name TEXT, phone TEXT, terms TEXT, credit_limit NUMERIC, notes TEXT, is_active BOOLEAN,
  balance NUMERIC, oldest_unpaid_at TIMESTAMPTZ, due_date DATE, overdue BOOLEAN, last_payment_at TIMESTAMPTZ,
  kind TEXT
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);
  RETURN QUERY
  WITH e AS (SELECT * FROM debt_entries de WHERE de.branch_id = p_branch_id),
  agg AS (
    SELECT e.account_id,
           SUM(CASE WHEN e.kind = 'payment' THEN -e.amount ELSE e.amount END) AS bal,
           SUM(CASE WHEN e.kind = 'payment' THEN e.amount WHEN e.kind = 'adjustment' AND e.amount < 0 THEN -e.amount ELSE 0 END) AS paid,
           MAX(e.created_at) FILTER (WHERE e.kind = 'payment') AS last_pay
      FROM e GROUP BY e.account_id),
  debit AS (
    SELECT e.account_id, e.created_at,
           SUM(e.amount) OVER (PARTITION BY e.account_id ORDER BY e.created_at, e.id) AS running
      FROM e WHERE e.kind = 'charge' OR (e.kind = 'adjustment' AND e.amount > 0)),
  oldest AS (
    SELECT d.account_id, MIN(d.created_at) AS at FROM debit d LEFT JOIN agg c ON c.account_id = d.account_id
     WHERE d.running > COALESCE(c.paid, 0) + 0.005 GROUP BY d.account_id),
  s AS (
    SELECT a.*, COALESCE(g.bal, 0) AS bal, o.at AS oldest_at, g.last_pay
      FROM debt_accounts a LEFT JOIN agg g ON g.account_id = a.id LEFT JOIN oldest o ON o.account_id = a.id
     WHERE a.branch_id = p_branch_id)
  SELECT s.id, s.name, s.phone, s.terms, s.credit_limit, s.notes, s.is_active, s.bal,
         CASE WHEN s.bal > 0.005 THEN s.oldest_at END,
         CASE WHEN s.bal > 0.005 AND s.oldest_at IS NOT NULL THEN
           ((s.oldest_at AT TIME ZONE p_tz) + CASE s.terms WHEN 'weekly' THEN interval '7 days' WHEN 'monthly' THEN interval '1 month' END)::date END,
         COALESCE(s.bal > 0.005 AND s.terms <> 'flexible' AND s.oldest_at IS NOT NULL AND
           ((s.oldest_at AT TIME ZONE p_tz) + CASE s.terms WHEN 'weekly' THEN interval '7 days' ELSE interval '1 month' END)::date
             < (NOW() AT TIME ZONE p_tz)::date, false),
         s.last_pay, s.kind
    FROM s ORDER BY s.name;
END; $$;
REVOKE ALL ON FUNCTION public.debt_account_summary(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.debt_account_summary(TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ============================================================
-- ROLLBACK (manual): re-run 0036's pay_order and 0038's debt_account_summary
-- (DROP FUNCTION public.debt_account_summary(TEXT, TEXT) first), then
--   DROP FUNCTION IF EXISTS public.debt_account_discount_pct(TEXT);
--   ALTER TABLE debt_accounts DROP COLUMN IF EXISTS kind;
-- ============================================================
