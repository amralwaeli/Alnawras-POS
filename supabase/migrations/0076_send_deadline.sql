-- ============================================================
-- 0076_send_deadline.sql
--
-- A waiter device on the shop network that gets no answer from the server within 4 seconds
-- queues the send and prints its tickets straight to the printers. If that slow send still
-- reached the server and was saved, the print station would print the same tickets again.
--
-- submit_order_items takes an optional p_deadline_ms (epoch milliseconds, set by the device a
-- margin before its own cutoff). A send whose work finishes after it is refused with
-- "Sent too late (server_ms=…)" and nothing is saved (no lines, no stock taken). The device's
-- queue then adds the lines through the same function (no deadline), with "printed": true on
-- the lines it printed, so the station does not print them (0048). server_ms is for diagnosis.
--
-- server_time_ms() is the server's clock, which the device reads (correcting for half the round trip)
-- to set that deadline on the server's clock: a device clock that is fast or slow does not move it.
--
-- Same function otherwise (0048). The old 5-argument version is dropped so PostgREST has one
-- candidate; callers that do not send p_deadline_ms (old apps, the offline queue, the tests)
-- get NULL = no deadline. Apply BEFORE deploying the matching client. Idempotent.
-- Do NOT re-run 0048 or 0031 after this: they would bring back the 5-argument submit_order_items next
-- to this one, and PostgREST could no longer choose between them (every send would fail).
-- ============================================================

DROP FUNCTION IF EXISTS public.submit_order_items(TEXT, TEXT, TEXT, TEXT, JSONB);

CREATE OR REPLACE FUNCTION public.submit_order_items(
  p_order_id TEXT, p_branch_id TEXT, p_added_by TEXT, p_added_by_name TEXT, p_items JSONB,
  p_deadline_ms BIGINT DEFAULT NULL
) RETURNS TABLE (
  id TEXT, product_id TEXT, product_name TEXT, quantity INT,
  price NUMERIC, subtotal NUMERIC, station TEXT, status TEXT,
  notes TEXT, modifiers JSONB, added_by_name TEXT
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_now_ms BIGINT;
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);
  RETURN QUERY SELECT * FROM public._add_order_items(p_order_id, p_branch_id, p_added_by, p_added_by_name, p_items);
  UPDATE order_items oi SET printed_at = now()
  WHERE oi.order_id = p_order_id AND oi.printed_at IS NULL
    AND oi.id IN (SELECT e->>'client_id' FROM jsonb_array_elements(p_items) e
                  WHERE jsonb_typeof(e->'printed') = 'boolean' AND (e->>'printed')::boolean);
  -- Checked last (after any lock wait), so a send saved here was saved before the device gave up on it.
  v_now_ms := floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint;
  IF p_deadline_ms IS NOT NULL AND v_now_ms > p_deadline_ms THEN
    RAISE EXCEPTION 'Sent too late (server_ms=%)', v_now_ms;
  END IF;
END; $$;

REVOKE ALL ON FUNCTION public.submit_order_items(TEXT, TEXT, TEXT, TEXT, JSONB, BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_order_items(TEXT, TEXT, TEXT, TEXT, JSONB, BIGINT) TO authenticated;

CREATE OR REPLACE FUNCTION public.server_time_ms() RETURNS BIGINT
LANGUAGE sql VOLATILE AS $$ SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint $$;
REVOKE ALL ON FUNCTION public.server_time_ms() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.server_time_ms() TO authenticated;

-- A refused queue replay deletes the bill its send started, if it is still empty. One call, under the
-- bill's row lock (the lock _add_order_items takes), so another device's items cannot land between the
-- check and the delete (ON DELETE CASCADE would wipe them). Returns whether it deleted the bill.
CREATE OR REPLACE FUNCTION public.drop_empty_bill(p_branch_id TEXT, p_order_id TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);
  PERFORM 1 FROM orders WHERE id = p_order_id AND branch_id = p_branch_id AND status = 'open' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM order_items WHERE order_id = p_order_id)
     OR EXISTS (SELECT 1 FROM order_payments WHERE order_id = p_order_id) THEN
    RETURN false;
  END IF;
  BEGIN
    UPDATE tables SET status = 'available', current_order_id = NULL WHERE current_order_id = p_order_id;
    DELETE FROM orders WHERE id = p_order_id AND branch_id = p_branch_id;
    RETURN true;
  EXCEPTION WHEN foreign_key_violation THEN
    RETURN false;   -- something else points at this bill: keep it (empty), as 0050
  END;
END; $$;
REVOKE ALL ON FUNCTION public.drop_empty_bill(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.drop_empty_bill(TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ROLLBACK (manual): DROP FUNCTION public.drop_empty_bill(TEXT, TEXT); DROP FUNCTION public.server_time_ms();
--                    DROP FUNCTION public.submit_order_items(TEXT, TEXT, TEXT, TEXT, JSONB, BIGINT);
--                    then re-run submit_order_items and its REVOKE/GRANT from 0048. Deploy the old client first.
