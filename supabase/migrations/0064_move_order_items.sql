-- ============================================================
-- 0064_move_order_items.sql
--
-- Move SOME items of an open table bill to a free table, on a new open
-- dine-in bill there. The rest stays on the old bill. (Moving every item is
-- move_order_to_table, unchanged: the app still calls that for the whole table.)
--
--   * Only unpaid, non-cancelled items of the bill move; a stale or paid id
--     refuses the whole call. Items move with every column unchanged
--     (status, printed_at, print claims), so nothing prints again.
--   * Both bills' totals as void_order_item: open bill, tax 0, discount kept.
--   * Refused when it would empty the old bill (use the whole move instead).
--   * If the old bill keeps only paid items (split payment), it is completed
--     exactly as the last split payment completes it, and its table is freed.
--   * Payments, loyalty, debt, pickup tokens and the old table's QR party
--     stay with the old bill. A party already scanned in at the target table
--     joins the new bill through tables.current_order_id (guest_submit, 0029).
--
-- REQUIRES: 0031, 0058, 0061. Idempotent.
-- ============================================================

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
  v_left_unpaid INT;
  v_sub         NUMERIC;
  v_done        BOOLEAN := false;
  v_bill        TEXT;
  v_group       TEXT;
  v_tax_enabled BOOLEAN := false;
  v_tax_rate    NUMERIC := 0;
  v_tax_incl    BOOLEAN := false;
  v_collected   NUMERIC;
  v_full_sub    NUMERIC;
  v_pretax      NUMERIC;
  v_tax         NUMERIC := 0;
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
  SELECT COUNT(*), COUNT(*) FILTER (WHERE NOT paid) INTO v_left_live, v_left_unpaid FROM order_items
    WHERE order_id = p_order_id AND NOT (id = ANY(p_item_ids)) AND status IS DISTINCT FROM 'cancelled';
  IF v_left_live = 0 THEN
    RAISE EXCEPTION 'All items are ticked — use Move Table to move the whole table';
  END IF;

  -- The new bill, as guest_submit opens one (dine-in: bill number at payment).
  v_new := 'order-' || substr(public._random_token(), 1, 24);
  -- The split discount already agreed on the bill (0058) carries over to the moved items.
  INSERT INTO orders(id, table_id, table_number, status, order_type, branch_id, waiters, subtotal, tax, total, split_discount_pct)
    VALUES (v_new, p_to_table_id, v_to.number, 'open', 'dine-in', p_branch_id,
            CASE WHEN jsonb_typeof(v_from.waiters) = 'array' THEN v_from.waiters ELSE '[]'::jsonb END, 0, 0, 0,
            v_from.split_discount_pct);

  UPDATE order_items SET order_id = v_new WHERE order_id = p_order_id AND id = ANY(p_item_ids);
  GET DIAGNOSTICS v_moved = ROW_COUNT;

  SELECT COALESCE(SUM(subtotal), 0) INTO v_sub FROM order_items
    WHERE order_id = v_new AND status IS DISTINCT FROM 'cancelled';
  UPDATE orders SET subtotal = v_sub, tax = 0, total = v_sub WHERE id = v_new;
  SELECT COALESCE(SUM(subtotal), 0) INTO v_sub FROM order_items
    WHERE order_id = p_order_id AND status IS DISTINCT FROM 'cancelled';
  UPDATE orders SET subtotal = v_sub, tax = 0, total = v_sub WHERE id = p_order_id;

  UPDATE tables SET status = 'occupied', current_order_id = v_new WHERE id = p_to_table_id;

  -- Only paid items left: complete the old bill as _pay_order_items_impl (0058)
  -- does on the last split payment. Keep this block in step with it.
  IF v_left_unpaid = 0 THEN
    v_done := true;
    v_bill := COALESCE(v_from.bill_number, public.next_bill_number(p_branch_id, v_from.order_type));
    SELECT tax_enabled, tax_rate, tax_inclusive INTO v_tax_enabled, v_tax_rate, v_tax_incl
      FROM branch_settings WHERE branch_id = p_branch_id;
    SELECT COALESCE(SUM(amount), 0) INTO v_collected FROM order_payments WHERE order_id = p_order_id;
    v_full_sub := v_sub;
    IF v_tax_enabled AND v_tax_rate > 0 AND v_tax_incl AND v_from.split_discount_pct = 0 THEN
      v_pretax := round(v_collected / (1 + v_tax_rate / 100), 2);
      UPDATE orders SET status='completed', completed_at=NOW(), payment_status='paid',
        payment_method='split', bill_number=v_bill,
        subtotal=v_pretax, tax=(v_collected - v_pretax), total=v_collected,
        discount=GREATEST(0, v_full_sub - v_collected)
        WHERE id = p_order_id;
    ELSIF v_from.split_discount_pct = 0 THEN
      UPDATE orders SET status='completed', completed_at=NOW(), payment_status='paid',
        payment_method='split', bill_number=v_bill,
        subtotal=v_full_sub, tax=round(v_collected - v_full_sub, 2), total=v_collected
        WHERE id = p_order_id;
    ELSE
      IF v_tax_enabled AND v_tax_rate > 0 AND v_tax_incl THEN
        v_pretax := v_collected;
        v_tax    := round(v_collected - v_collected / (1 + v_tax_rate / 100), 2);
      ELSIF v_tax_enabled AND v_tax_rate > 0 THEN
        v_pretax := round(v_collected / (1 + v_tax_rate / 100), 2);
        v_tax    := v_collected - v_pretax;
      ELSE
        v_pretax := v_collected;
      END IF;
      UPDATE orders SET status='completed', completed_at=NOW(), payment_status='paid',
        payment_method='split', bill_number=v_bill,
        subtotal=v_full_sub, tax=v_tax, total=v_collected,
        discount=GREATEST(0, v_full_sub - v_pretax)
        WHERE id = p_order_id;
    END IF;

    IF v_from.table_id IS NOT NULL THEN
      UPDATE tables SET status='available', current_order_id=NULL, ordering_enabled=false
        WHERE id = v_from.table_id;
      SELECT id INTO v_group FROM order_groups WHERE table_id = v_from.table_id AND status = 'active';
      IF v_group IS NOT NULL THEN
        UPDATE guest_sessions SET status='closed' WHERE group_id = v_group;
        UPDATE order_groups   SET status='closed', closed_at=NOW() WHERE id = v_group;
      END IF;
      UPDATE qr_sessions SET active=false, last_activity_at=NOW() WHERE table_id = v_from.table_id;
    END IF;
  END IF;

  INSERT INTO audit_logs(id, action, entity, entity_id, user_id, user_name, branch_id, details)
    VALUES ('aud-' || substr(public._random_token(), 1, 20), 'order.items_moved', 'order', v_new,
            NULL, left(p_actor_name, 100), p_branch_id,
            jsonb_build_object('from', p_order_id, 'from_table', v_from.table_number, 'to_table', v_to.number,
                               'items', to_jsonb(p_item_ids), 'from_completed', v_done));

  RETURN jsonb_build_object('new_order_id', v_new, 'moved_items', v_moved, 'from_completed', v_done);
END; $$;

REVOKE ALL ON FUNCTION public.move_order_items(TEXT, TEXT, TEXT[], TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.move_order_items(TEXT, TEXT, TEXT[], TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ROLLBACK (manual): DROP FUNCTION IF EXISTS public.move_order_items(TEXT, TEXT, TEXT[], TEXT, TEXT);
