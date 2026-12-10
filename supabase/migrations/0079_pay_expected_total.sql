-- ============================================================
-- 0079_pay_expected_total.sql
--
-- Paying the whole bill: the till sends the total it shows the cashier. If an
-- item was added or removed on another device meanwhile, the total pay_order
-- works out differs, and the payment is refused with nothing charged:
--   'bill_changed: The bill changed (now RM X). Check it and try again.'
--
--   * pay_order 9-arg = the 8-arg (0071) + p_expected_total. It runs the 8-arg
--     form and compares its total; a mismatch raises, which rolls back the
--     whole call (payment rows, points, table, bill status).
--   * p_expected_total NULL = no check (same as the 8-arg form).
--   * The 8-arg form is unchanged, so old app versions pay as before.
--   * No DEFAULT on p_expected_total: an 8-key call from an old tablet would
--     then match both forms and PostgREST refuses it as ambiguous (PGRST203).
--   * Split-by-item (pay_order_items) is unchanged: a guest pays for the
--     items they picked, which other devices' changes do not alter.
--
-- REQUIRES: 0071. Idempotent. Apply BEFORE deploying the matching client.
-- ============================================================

CREATE OR REPLACE FUNCTION public.pay_order(
  p_order_id       TEXT,
  p_branch_id      TEXT,
  p_payments       JSONB,
  p_discount       NUMERIC,
  p_cashier_id     TEXT,
  p_cashier_name   TEXT,
  p_customer_id    UUID,
  p_redeem_points  INT,
  p_expected_total NUMERIC            -- the total the till showed; NULL = no check
) RETURNS JSONB
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  r JSONB;
BEGIN
  r := public.pay_order(p_order_id, p_branch_id, p_payments, p_discount, p_cashier_id, p_cashier_name,
                        p_customer_id, p_redeem_points);
  IF p_expected_total IS NOT NULL AND abs((r->>'total')::numeric - round(p_expected_total, 2)) > 0.005 THEN
    RAISE EXCEPTION 'bill_changed: The bill changed (now % %). Check it and try again.',
      COALESCE((SELECT NULLIF(trim(currency), '') FROM branch_settings WHERE branch_id = p_branch_id), 'RM'),
      to_char((r->>'total')::numeric, 'FM999999990.00');
  END IF;
  RETURN r;
END; $$;
REVOKE ALL ON FUNCTION public.pay_order(TEXT, TEXT, JSONB, NUMERIC, TEXT, TEXT, UUID, INT, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pay_order(TEXT, TEXT, JSONB, NUMERIC, TEXT, TEXT, UUID, INT, NUMERIC) TO authenticated;

-- ROLLBACK (manual): DROP FUNCTION public.pay_order(TEXT, TEXT, JSONB, NUMERIC, TEXT, TEXT, UUID, INT, NUMERIC);
