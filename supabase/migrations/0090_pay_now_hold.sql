-- 0090: Pay now on the takeaway screen sends nothing to the kitchen before the bill is paid in full.
--   orders.kitchen_hold   true = no kitchen gets this bill's items yet
--   hold_takeaway         saves such a takeaway with its items in one transaction, on a branch whose
--                         branches.enabled_features has "pilot": true. No bill number: paying gives it one,
--                         so a Pay now that is given up burns none. Returns the bill with its order_items.
--   drop_held_takeaway    deletes it again when the payment window closes unpaid; its stock comes back (0035).
--                         'dropped'; 'gone' = no such bill (or all its items were cancelled); 'paid' = paid in
--                         full; 'open' = still an open bill (partly paid, or not held): nothing was deleted.
--   claim_print_jobs      0072's with one more condition: a held bill's unprinted items are left alone.
--   _release_kitchen_hold ends the hold in the transaction that completes the bill, whichever path does
--                         (pay_order, pay_order_items, voiding the last unpaid item). The items get that
--                         moment as created_at: one ticket, and never past claim_print_jobs' 12 hours.
-- Apply BEFORE deploying the matching client. Older clients keep working. REQUIRES: 0072, 0086. Idempotent.
-- Do NOT re-run 0072 or older after this: their claim_print_jobs prints held bills.

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS kitchen_hold BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.hold_takeaway(
  p_branch_id TEXT, p_order_id TEXT, p_added_by TEXT, p_added_by_name TEXT, p_customer_name TEXT, p_items JSONB
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);
  IF NOT EXISTS (SELECT 1 FROM branches b WHERE b.id = p_branch_id AND b.enabled_features->>'pilot' = 'true') THEN
    RAISE EXCEPTION 'Pay now is not switched on for this branch';
  END IF;
  INSERT INTO orders(id, table_number, status, order_type, branch_id, waiters, customer_name, kitchen_hold)
  VALUES (p_order_id, 0, 'open', 'takeaway', p_branch_id, jsonb_build_array(p_added_by),
          NULLIF(left(btrim(p_customer_name), 40), ''), true);
  PERFORM public._add_order_items(p_order_id, p_branch_id, p_added_by, p_added_by_name, p_items);
  RETURN (SELECT to_jsonb(o) || jsonb_build_object('order_items',
            (SELECT jsonb_agg(to_jsonb(oi)) FROM order_items oi WHERE oi.order_id = o.id))
          FROM orders o WHERE o.id = p_order_id);
END; $$;
REVOKE ALL ON FUNCTION public.hold_takeaway(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hold_takeaway(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.drop_held_takeaway(p_branch_id TEXT, p_order_id TEXT) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_order orders%ROWTYPE;
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);
  -- The lock every payment takes: a payment on its way is either seen here or finds no bill.
  SELECT * INTO v_order FROM orders WHERE id = p_order_id AND branch_id = p_branch_id FOR UPDATE;
  IF NOT FOUND OR v_order.status = 'cancelled' THEN RETURN 'gone'; END IF;
  IF v_order.status = 'completed' THEN RETURN 'paid'; END IF;
  IF NOT v_order.kitchen_hold
     OR EXISTS (SELECT 1 FROM order_payments WHERE order_id = p_order_id)
     OR EXISTS (SELECT 1 FROM order_items WHERE order_id = p_order_id AND paid) THEN
    RETURN 'open';
  END IF;
  DELETE FROM orders WHERE id = p_order_id;
  RETURN 'dropped';
END; $$;
REVOKE ALL ON FUNCTION public.drop_held_takeaway(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.drop_held_takeaway(TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public._release_kitchen_hold() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  NEW.kitchen_hold := false;
  UPDATE order_items SET created_at = now() WHERE order_id = NEW.id AND printed_at IS NULL;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public._release_kitchen_hold() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS orders_release_kitchen_hold ON public.orders;
CREATE TRIGGER orders_release_kitchen_hold BEFORE UPDATE OF status ON public.orders
  FOR EACH ROW WHEN (OLD.kitchen_hold AND NEW.status = 'completed')
  EXECUTE FUNCTION public._release_kitchen_hold();

CREATE OR REPLACE FUNCTION public.claim_print_jobs(p_branch_id TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_items JSONB; v_cancels JSONB;
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);

  WITH picked AS (
    SELECT oi.id FROM order_items oi
    WHERE oi.branch_id = p_branch_id AND oi.status = 'cancelled' AND oi.cancel_printed_at IS NULL
      AND oi.printed_at IS NOT NULL AND COALESCE(oi.cancelled_at, now()) > now() - interval '12 hours'
    FOR UPDATE SKIP LOCKED
  ), done AS (
    UPDATE order_items oi SET cancel_printed_at = now() FROM picked WHERE oi.id = picked.id RETURNING oi.*
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', d.id, 'product_name', d.product_name, 'quantity', d.quantity, 'modifiers', d.modifiers,
      'station', d.station, 'by', d.cancelled_by_name, 'reason', d.cancel_reason, 'takeaway', d.takeaway,
      'also', COALESCE((SELECT p.also_stations FROM products p WHERE p.id = d.product_id), '{}'),
      'table_number', o.table_number, 'order_type', o.order_type, 'bill_number', o.bill_number, 'customer_name', o.customer_name)), '[]'::jsonb)
  INTO v_cancels
  FROM done d JOIN orders o ON o.id = d.order_id;

  WITH picked AS (
    SELECT oi.id FROM order_items oi
    WHERE oi.branch_id = p_branch_id AND oi.printed_at IS NULL AND oi.created_at > now() - interval '12 hours'
      AND NOT EXISTS (SELECT 1 FROM orders h WHERE h.id = oi.order_id AND h.kitchen_hold)   -- 0090
      AND (oi.print_claimed_at IS NULL OR oi.print_claimed_at <
           now() - CASE WHEN oi.print_error IS NULL THEN interval '2 minutes' ELSE interval '15 seconds' END)
    FOR UPDATE SKIP LOCKED
  ), done AS (
    UPDATE order_items oi SET
      print_claimed_at  = CASE WHEN oi.status = 'cancelled' THEN NULL  ELSE now() END,
      print_error       = CASE WHEN oi.status = 'cancelled' THEN NULL  ELSE oi.print_error END,
      printed_at        = CASE WHEN oi.status = 'cancelled' THEN now() ELSE NULL END,
      cancel_printed_at = CASE WHEN oi.status = 'cancelled' THEN now() ELSE oi.cancel_printed_at END
    FROM picked WHERE oi.id = picked.id RETURNING oi.*
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', d.id, 'order_id', d.order_id, 'product_name', d.product_name, 'quantity', d.quantity,
      'notes', d.notes, 'modifiers', d.modifiers, 'station', d.station, 'added_by_name', d.added_by_name, 'takeaway', d.takeaway,
      'created_at', d.created_at,
      'also', COALESCE((SELECT p.also_stations FROM products p WHERE p.id = d.product_id), '{}'),
      'option_stations', (SELECT jsonb_object_agg(mo.id, mo.station) FROM modifier_options mo
                          WHERE mo.station IS NOT NULL
                            AND mo.id IN (SELECT m->>'optionId' FROM jsonb_array_elements(COALESCE(d.modifiers, '[]'::jsonb)) m)),
      'table_number', o.table_number, 'order_type', o.order_type, 'bill_number', o.bill_number, 'customer_name', o.customer_name,
      'add_on', EXISTS (SELECT 1 FROM order_items x WHERE x.order_id = d.order_id AND x.created_at < d.created_at))
    ORDER BY d.created_at) FILTER (WHERE d.status IS DISTINCT FROM 'cancelled'), '[]'::jsonb)
  INTO v_items
  FROM done d JOIN orders o ON o.id = d.order_id;

  RETURN jsonb_build_object('items', v_items, 'cancels', v_cancels);
END; $$;

NOTIFY pgrst, 'reload schema';

-- ROLLBACK (manual; the old client first). Pay or cancel the held bills before: without this claim they print unpaid.
--   SELECT id FROM orders WHERE kitchen_hold AND status = 'open';
--   re-run claim_print_jobs from 0072, then
--   DROP TRIGGER IF EXISTS orders_release_kitchen_hold ON public.orders; DROP FUNCTION IF EXISTS public._release_kitchen_hold();
--   DROP FUNCTION IF EXISTS public.hold_takeaway(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB); DROP FUNCTION IF EXISTS public.drop_held_takeaway(TEXT, TEXT);
--   ALTER TABLE public.orders DROP COLUMN IF EXISTS kitchen_hold;
