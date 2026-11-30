-- ============================================================
-- 0070_complete_paid_bill_on_void.sql
--
-- A split bill whose only unpaid item is voided now completes, as if the last
-- split payment had covered it. Before this, such a bill stayed 'open' with
-- every live item paid: nothing was left to pay and the table was stuck.
--
--   * _complete_bill_if_all_paid(order): the completion block of
--     _pay_order_items_impl (0058), unchanged. Fires only on an open bill
--     with order_payments, >= 1 live item and no live unpaid item.
--   * void_order_item (0061 body, same signature/grants) calls it after
--     _close_bill_if_empty.
--   * move_order_items (0064 body, same signature/grants) calls it instead
--     of its copy of that block.
--   * One-off cleanup completes bills already stuck that way.
--
-- _pay_order_items_impl keeps its own copy (0058); keep the two in step.
--
-- REQUIRES: 0058, 0061, 0064. Idempotent.
-- ============================================================

CREATE OR REPLACE FUNCTION public._complete_bill_if_all_paid(p_order_id TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_order       orders%ROWTYPE;
  v_bill_number TEXT;
  v_group_id    TEXT;
  v_tax_enabled BOOLEAN := false;
  v_tax_rate    NUMERIC := 0;
  v_tax_incl    BOOLEAN := false;
  v_full_sub    NUMERIC := 0;
  v_collected   NUMERIC := 0;
  v_pretax      NUMERIC := 0;
  v_pct         NUMERIC;
  v_tax         NUMERIC := 0;
BEGIN
  SELECT * INTO v_order FROM orders WHERE id = p_order_id AND status = 'open' FOR UPDATE;
  IF NOT FOUND
     OR NOT EXISTS (SELECT 1 FROM order_payments WHERE order_id = p_order_id)
     OR NOT EXISTS (SELECT 1 FROM order_items WHERE order_id = p_order_id AND status IS DISTINCT FROM 'cancelled')
     OR EXISTS (SELECT 1 FROM order_items WHERE order_id = p_order_id
                  AND paid = false AND status IS DISTINCT FROM 'cancelled') THEN
    RETURN false;
  END IF;

  -- From here: the v_remaining = 0 block of _pay_order_items_impl (0058).
  v_pct := v_order.split_discount_pct;
  SELECT tax_enabled, tax_rate, tax_inclusive INTO v_tax_enabled, v_tax_rate, v_tax_incl
    FROM branch_settings WHERE branch_id = v_order.branch_id;

  IF v_order.bill_number IS NULL THEN
    v_bill_number := public.next_bill_number(v_order.branch_id, v_order.order_type);
  ELSE
    v_bill_number := v_order.bill_number;
  END IF;

  SELECT COALESCE(SUM(amount), 0)   INTO v_collected FROM order_payments WHERE order_id = p_order_id;
  SELECT COALESCE(SUM(subtotal), 0) INTO v_full_sub  FROM order_items
    WHERE order_id = p_order_id AND status IS DISTINCT FROM 'cancelled';

  IF v_tax_enabled AND v_tax_rate > 0 AND v_tax_incl AND v_pct = 0 THEN
    v_pretax := round(v_collected / (1 + v_tax_rate / 100), 2);
    UPDATE orders SET status='completed', completed_at=NOW(), payment_status='paid',
      payment_method='split', bill_number=v_bill_number,
      subtotal=v_pretax, tax=(v_collected - v_pretax), total=v_collected,
      discount=GREATEST(0, v_full_sub - v_collected)
      WHERE id = p_order_id;
  ELSIF v_pct = 0 THEN
    UPDATE orders SET status='completed', completed_at=NOW(), payment_status='paid',
      payment_method='split', bill_number=v_bill_number,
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
      payment_method='split', bill_number=v_bill_number,
      subtotal=v_full_sub, tax=v_tax, total=v_collected,
      discount=GREATEST(0, v_full_sub - v_pretax)
      WHERE id = p_order_id;
  END IF;

  IF v_order.table_id IS NOT NULL THEN
    UPDATE tables SET status='available', current_order_id=NULL, ordering_enabled=false
      WHERE id = v_order.table_id;
    SELECT id INTO v_group_id FROM order_groups WHERE table_id = v_order.table_id AND status = 'active';
    IF v_group_id IS NOT NULL THEN
      UPDATE guest_sessions SET status='closed' WHERE group_id = v_group_id;
      UPDATE order_groups   SET status='closed', closed_at=NOW() WHERE id = v_group_id;
    END IF;
    UPDATE qr_sessions SET active=false, last_activity_at=NOW() WHERE table_id = v_order.table_id;
  END IF;
  RETURN true;
END; $$;
REVOKE ALL ON FUNCTION public._complete_bill_if_all_paid(TEXT) FROM PUBLIC, anon, authenticated;

-- ── void_order_item: 0061 body + the call at the end ─────────
CREATE OR REPLACE FUNCTION public.void_order_item(
  p_item_id TEXT, p_order_id TEXT, p_branch_id TEXT,
  p_reason TEXT, p_actor_id TEXT, p_actor_name TEXT
) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE v_status TEXT; v_sub NUMERIC;
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);
  SELECT status INTO v_status FROM orders WHERE id = p_order_id AND branch_id = p_branch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found'; END IF;
  IF v_status <> 'open' THEN RAISE EXCEPTION 'Cannot void an item on a bill that has already been paid'; END IF;

  UPDATE order_items
     SET status = 'cancelled', cancelled_by = p_actor_id, cancelled_by_name = p_actor_name,
         cancel_reason = NULLIF(left(btrim(p_reason), 300), ''), cancelled_at = NOW()
   WHERE id = p_item_id AND order_id = p_order_id AND branch_id = p_branch_id
     AND NOT paid AND status IS DISTINCT FROM 'cancelled';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This item was already paid for or voided — it cannot be voided now.';
  END IF;

  SELECT COALESCE(SUM(subtotal), 0) INTO v_sub FROM order_items
    WHERE order_id = p_order_id AND branch_id = p_branch_id AND status IS DISTINCT FROM 'cancelled';
  UPDATE orders SET subtotal = v_sub, tax = 0, total = v_sub WHERE id = p_order_id;

  PERFORM public._close_bill_if_empty(p_order_id);
  PERFORM public._complete_bill_if_all_paid(p_order_id);
END; $$;

REVOKE ALL ON FUNCTION public.void_order_item(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_order_item(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- ── move_order_items: 0064 body, its completion copy replaced by the helper ──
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
  v_sub         NUMERIC;
  v_done        BOOLEAN := false;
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
  SELECT COUNT(*) INTO v_left_live FROM order_items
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

  -- Only paid items left: complete the old bill as the last split payment does.
  v_done := public._complete_bill_if_all_paid(p_order_id);

  INSERT INTO audit_logs(id, action, entity, entity_id, user_id, user_name, branch_id, details)
    VALUES ('aud-' || substr(public._random_token(), 1, 20), 'order.items_moved', 'order', v_new,
            NULL, left(p_actor_name, 100), p_branch_id,
            jsonb_build_object('from', p_order_id, 'from_table', v_from.table_number, 'to_table', v_to.number,
                               'items', to_jsonb(p_item_ids), 'from_completed', v_done));

  RETURN jsonb_build_object('new_order_id', v_new, 'moved_items', v_moved, 'from_completed', v_done);
END; $$;

REVOKE ALL ON FUNCTION public.move_order_items(TEXT, TEXT, TEXT[], TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.move_order_items(TEXT, TEXT, TEXT[], TEXT, TEXT) TO authenticated;

-- One-off cleanup of bills already stuck (re-running it only finds new ones).
-- next_bill_number checks the caller is a device of the bill's branch, so each bill is completed
-- as one of its own branch's device logins (a branch with none is skipped).
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT o.id, (SELECT bl.auth_uid FROM branch_logins bl WHERE bl.branch_id = o.branch_id LIMIT 1) AS uid
             FROM orders o
            WHERE o.status = 'open'
              AND EXISTS (SELECT 1 FROM order_payments p WHERE p.order_id = o.id)
              -- a ghost bill its table no longer points at: completing it would free that table's live bill (as 0061)
              AND (o.table_id IS NULL OR EXISTS (SELECT 1 FROM tables t WHERE t.current_order_id = o.id))
  LOOP
    CONTINUE WHEN r.uid IS NULL;
    PERFORM set_config('request.jwt.claim.sub', r.uid, true);
    PERFORM public._complete_bill_if_all_paid(r.id);
  END LOOP;
  PERFORM set_config('request.jwt.claim.sub', '', true);
END $$;

NOTIFY pgrst, 'reload schema';

-- ROLLBACK (manual): re-run void_order_item from 0061 and move_order_items from 0064, then
--                    DROP FUNCTION IF EXISTS public._complete_bill_if_all_paid(TEXT);
--                    (bills already completed stay 'completed'.)
