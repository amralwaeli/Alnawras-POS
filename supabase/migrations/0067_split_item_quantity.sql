-- ============================================================
-- 0067_split_item_quantity.sql
--
-- Split-by-item payment can pay PART of a line ("1 of 4 x Apple Juice"):
-- split_order_item cuts p_qty units off one unpaid line into a new line on the
-- same bill, which the app then pays with pay_order_items (unchanged).
--
--   * The new line is a copy of the original (modifiers, notes, station,
--     status, print state, added_by, created_at, ...) with only id, quantity
--     and subtotal changed, so nothing prints again.
--   * subtotal: new = price x p_qty, original keeps the rest, so the two always
--     add up to the old subtotal. The bill's totals do not change.
--   * Stock: lowering the original's quantity gives p_qty back (trigger, 0035);
--     the new line still holds those units, so they are taken again here.
--   * Refused while the original is being printed (claimed, not confirmed):
--     the copy would print a second time.
--   * Old app versions just see two lines.
--
-- REQUIRES: 0017, 0029, 0031, 0035, 0049. Idempotent.
-- ============================================================

CREATE OR REPLACE FUNCTION public.split_order_item(
  p_branch_id TEXT, p_order_id TEXT, p_item_id TEXT, p_qty INT
) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
  v_order orders%ROWTYPE;
  v_item  order_items%ROWTYPE;
  v_new   order_items%ROWTYPE;
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);

  SELECT * INTO v_order FROM orders WHERE id = p_order_id AND branch_id = p_branch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found'; END IF;
  IF v_order.status <> 'open' THEN RAISE EXCEPTION 'This bill has already been paid'; END IF;

  SELECT * INTO v_item FROM order_items WHERE id = p_item_id AND order_id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This item is not on this bill'; END IF;
  IF v_item.paid OR v_item.status IS NOT DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION 'This item was already paid or cancelled';
  END IF;
  IF p_qty IS NULL OR p_qty < 1 OR p_qty >= v_item.quantity THEN
    RAISE EXCEPTION 'Choose between 1 and % of this item', v_item.quantity - 1;
  END IF;
  -- A live claim, exactly the ones claim_print_jobs (0065) does not take back yet.
  IF (v_item.printed_at IS NULL AND v_item.print_claimed_at >=
       now() - CASE WHEN v_item.print_error IS NULL THEN interval '2 minutes' ELSE interval '15 seconds' END) THEN
    RAISE EXCEPTION 'This item is printing in the kitchen — try again in a moment';
  END IF;

  v_new := v_item;
  v_new.id       := 'item-' || substr(public._random_token(), 1, 24);
  v_new.quantity := p_qty;
  v_new.subtotal := v_item.price * p_qty;

  UPDATE order_items SET quantity = v_item.quantity - p_qty, subtotal = v_item.subtotal - v_new.subtotal
    WHERE id = p_item_id;
  INSERT INTO order_items SELECT v_new.*;
  IF v_item.stock_taken THEN   -- the trigger gave p_qty back; the new line holds them
    UPDATE products SET stock = stock - p_qty WHERE id = v_item.product_id AND branch_id = v_item.branch_id;
  END IF;

  RETURN v_new.id;
END; $$;

REVOKE ALL ON FUNCTION public.split_order_item(TEXT, TEXT, TEXT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.split_order_item(TEXT, TEXT, TEXT, INT) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ROLLBACK (manual): DROP FUNCTION IF EXISTS public.split_order_item(TEXT, TEXT, TEXT, INT);
