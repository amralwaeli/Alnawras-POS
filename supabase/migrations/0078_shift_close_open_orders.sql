-- ============================================================
-- 0078_shift_close_open_orders.sql
--
-- A shift cannot be ended while the branch still has an open bill staff can
-- reach: an order with status 'open' that is
--   * a takeaway or pickup (each has its own list on the tables screen), or a
--     dine-in bill a table points at (tables.current_order_id), and
--   * live, as 0061 means it: a non-cancelled item, or an order_payments row,
--     or a payment_status other than unpaid/rejected (paid online, or waiting
--     for a check).
-- That includes a part-paid split bill (it stays 'open' until the last item is
-- paid, 0058/0070) and a pickup still waiting for payment check or collection.
-- Finished bills are status 'completed' (paid) or 'cancelled'. A dine-in bill
-- no table points at, or one with only cancelled items and no money, cannot
-- be reached or has nothing to settle, so it does not block.
--
-- _open_order_labels(branch) holds that rule; the trigger and the app
-- (open_order_labels RPC, ShiftController.getOpenOrderLabels) both use it.
--
-- Enforced by a BEFORE UPDATE trigger on shifts, so every app version and
-- device is held to it. The refusal is a plain RAISE (code P0001) worded for
-- staff, starting "Can't end the shift:", listing the open bills, e.g.
--   Can't end the shift: 2 orders are still open — Table 5, Takeaway #1042.
--   Pay or cancel them first.
-- Labels follow the app (TablesView, DetailReports): "Table <n>",
-- "Takeaway #<bill>", "Pickup #<bill>".
--
-- The same trigger stamps closed_at with the server's time (whatever the app
-- sent), so a tablet with a wrong clock cannot move the end of the shift, and
-- refuses to close a shift that is already closed (two devices ending it at
-- once: the second would overwrite the first one's closing cash and time).
--
-- Only ShiftController.endShift closes a shift; no RPC or cron job does.
-- Apply BEFORE deploying the matching client (it calls open_order_labels).
-- Idempotent.
-- ============================================================

CREATE OR REPLACE FUNCTION public._open_order_labels(p_branch_id TEXT) RETURNS TEXT[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(array_agg(
           CASE o.order_type
             WHEN 'takeaway' THEN 'Takeaway #' || COALESCE(o.bill_number, '—')
             WHEN 'pickup'   THEN 'Pickup #'   || COALESCE(o.bill_number, '—')
             ELSE 'Table ' || o.table_number
           END ORDER BY o.created_at), '{}')
    FROM orders o
   WHERE o.branch_id = p_branch_id
     AND o.status = 'open'
     AND (COALESCE(o.order_type, 'dine-in') <> 'dine-in'
          OR EXISTS (SELECT 1 FROM tables t WHERE t.current_order_id = o.id))
     AND (EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.status IS DISTINCT FROM 'cancelled')
          OR EXISTS (SELECT 1 FROM order_payments p WHERE p.order_id = o.id)
          OR COALESCE(o.payment_status, 'unpaid') NOT IN ('unpaid', 'rejected'));
$$;
REVOKE ALL ON FUNCTION public._open_order_labels(TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.open_order_labels(p_branch_id TEXT) RETURNS TEXT[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);
  RETURN public._open_order_labels(p_branch_id);
END; $$;
REVOKE ALL ON FUNCTION public.open_order_labels(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_order_labels(TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public._shift_close_requires_no_open_orders() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_labels TEXT[];
  v_n      INT;
BEGIN
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'This shift was already ended on another device';
  END IF;
  v_labels := public._open_order_labels(NEW.branch_id);
  v_n := cardinality(v_labels);
  IF v_n > 0 THEN
    RAISE EXCEPTION 'Can''t end the shift: % still open — %. Pay or cancel them first.',
      CASE WHEN v_n = 1 THEN '1 order is' ELSE v_n || ' orders are' END, array_to_string(v_labels, ', ');
  END IF;
  NEW.closed_at := now();   -- the server's clock, not the closing tablet's
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public._shift_close_requires_no_open_orders() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS shifts_close_requires_no_open_orders ON public.shifts;
CREATE TRIGGER shifts_close_requires_no_open_orders BEFORE UPDATE OF status ON public.shifts
  FOR EACH ROW WHEN (NEW.status = 'closed')
  EXECUTE FUNCTION public._shift_close_requires_no_open_orders();

NOTIFY pgrst, 'reload schema';

-- ROLLBACK (manual):
--   DROP TRIGGER IF EXISTS shifts_close_requires_no_open_orders ON public.shifts;
--   DROP FUNCTION IF EXISTS public._shift_close_requires_no_open_orders();
--   DROP FUNCTION IF EXISTS public.open_order_labels(TEXT);
--   DROP FUNCTION IF EXISTS public._open_order_labels(TEXT);
