-- 0089: change the payment method of a paid bill recorded under the wrong one (cash, but the customer paid by QR).
--   payment_method_changes  one row per change; written only by change_payment_method
--   change_payment_method   admin only, on a branch whose branches.enabled_features has "pilot": true.
--                           The bill must have exactly one payment (cash, card, qr or bank), no refund,
--                           and be paid in the shift that is still open: an ended shift was already counted.
--                           Changes order_payments.method (what reports and the drawer's expected cash add up)
--                           and orders.payment_method (what the bill lists show).
-- Locks the order, then the shift. Ending a shift (0078) locks no order, so the two cannot block each other.
-- Apply BEFORE deploying the matching client (it reads the new table with every bill). Older clients keep working.
-- REQUIRES: 0059, 0084. Idempotent.

CREATE TABLE IF NOT EXISTS public.payment_method_changes (
  id              TEXT PRIMARY KEY,
  branch_id       TEXT NOT NULL,
  order_id        TEXT NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  payment_id      TEXT NOT NULL,
  from_method     TEXT NOT NULL,
  to_method       TEXT NOT NULL,
  amount          NUMERIC(10,2) NOT NULL,
  changed_by_id   TEXT,
  changed_by_name TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payment_method_changes_order_idx ON public.payment_method_changes(order_id);

ALTER TABLE public.payment_method_changes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS branch_read ON public.payment_method_changes;
CREATE POLICY branch_read ON public.payment_method_changes FOR SELECT TO authenticated
  USING (branch_id = (SELECT public.current_device_branch()));
REVOKE ALL ON public.payment_method_changes FROM anon;
GRANT SELECT ON public.payment_method_changes TO authenticated;   -- new projects do not grant it by default
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.payment_method_changes FROM authenticated;   -- writes only through change_payment_method

CREATE OR REPLACE FUNCTION public.change_payment_method(
  p_branch_id TEXT, p_order_id TEXT, p_from TEXT, p_to TEXT, p_actor_id TEXT, p_actor_name TEXT
) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_order  orders%ROWTYPE;
  v_pay    order_payments%ROWTYPE;
  v_opened TIMESTAMPTZ;
  v_n      INT;
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);
  IF NOT EXISTS (SELECT 1 FROM branches b WHERE b.id = p_branch_id AND b.enabled_features->>'pilot' = 'true') THEN
    RAISE EXCEPTION 'Changing the payment method is not switched on for this branch';
  END IF;
  -- The website's administrator has no users row: its id is 'web-admin-' and the branch id.
  IF p_actor_id IS DISTINCT FROM 'web-admin-' || p_branch_id
     AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = p_actor_id AND u.branch_id = p_branch_id AND u.role = 'admin') THEN
    RAISE EXCEPTION 'Only the admin can change the payment method';
  END IF;
  IF p_to IS NULL OR p_to NOT IN ('cash', 'card', 'qr', 'bank') OR p_to = p_from THEN
    RAISE EXCEPTION 'Choose another payment method: cash, card, QR or bank';
  END IF;

  SELECT * INTO v_order FROM orders WHERE id = p_order_id AND branch_id = p_branch_id FOR UPDATE;
  IF NOT FOUND OR v_order.status IS DISTINCT FROM 'completed' THEN
    RAISE EXCEPTION 'Only a paid bill can have its payment method changed';
  END IF;

  SELECT count(*) INTO v_n FROM order_payments WHERE order_id = p_order_id;
  IF v_n <> 1 THEN RAISE EXCEPTION 'Only a bill with one payment can have its payment method changed'; END IF;
  SELECT * INTO v_pay FROM order_payments WHERE order_id = p_order_id;
  IF v_pay.method IS DISTINCT FROM p_from THEN
    RAISE EXCEPTION 'This bill was changed meanwhile. Open it again.';
  END IF;
  IF p_from NOT IN ('cash', 'card', 'qr', 'bank') THEN
    RAISE EXCEPTION 'A bill charged to a customer account cannot have its payment method changed';
  END IF;
  IF EXISTS (SELECT 1 FROM refunds WHERE order_id = p_order_id) THEN
    RAISE EXCEPTION 'This bill was refunded, so its payment method can no longer be changed';
  END IF;

  -- Locked, so the shift cannot end in between.
  SELECT opened_at INTO v_opened FROM shifts WHERE branch_id = p_branch_id AND status = 'open' FOR UPDATE;
  IF v_opened IS NULL OR v_pay.created_at < v_opened THEN
    RAISE EXCEPTION 'This bill''s shift is already closed, so its payment method can no longer be changed.';
  END IF;

  UPDATE order_payments SET method = p_to WHERE id = v_pay.id AND method = p_from;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN RAISE EXCEPTION 'This bill was changed meanwhile. Open it again.'; END IF;
  UPDATE orders SET payment_method = upper(p_to) WHERE id = p_order_id;   -- as pay_order stores it
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN RAISE EXCEPTION 'This bill was changed meanwhile. Open it again.'; END IF;

  INSERT INTO payment_method_changes(id, branch_id, order_id, payment_id, from_method, to_method, amount, changed_by_id, changed_by_name)
  VALUES ('pmc-' || substr(public._random_token(), 1, 20), p_branch_id, p_order_id, v_pay.id, p_from, p_to, v_pay.amount, p_actor_id, p_actor_name);
  RETURN p_to;
END; $$;
REVOKE ALL ON FUNCTION public.change_payment_method(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.change_payment_method(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ROLLBACK (manual; only after the matching client is gone, it reads the table; loses who changed what):
--   DROP FUNCTION IF EXISTS public.change_payment_method(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT);
--   DROP TABLE IF EXISTS public.payment_method_changes;
