-- ============================================================
-- 0072_item_takeaway.sql
--
-- On a dine-in bill, part of a line can be packed to take away ("4 x Chicken, 1 takeaway").
-- The app sends that part as its own line with takeaway: true. Same price.
--
-- 1. order_items.takeaway BOOLEAN NOT NULL DEFAULT false.
-- 2. _add_order_items is 0066's with one change: each line may carry takeaway (JSON true);
--    anything else, or nothing (old apps), stores false. Same signature and return.
-- 3. claim_print_jobs is 0065's with one change: item and cancel rows also carry takeaway.
--    Same JSONB return; old print stations ignore the field.
-- split_order_item (0067) copies the whole row (v_new := v_item); move_order_items (0070)
-- and merge_orders (0060) only change order_id, so the flag stays with the line.
--
-- Additive. Apply BEFORE deploying the matching client. Idempotent.
-- RLS: new column on a table whose policies are row-level and grants table-level (0032).
-- ============================================================

ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS takeaway BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public._add_order_items(
  p_order_id      TEXT,
  p_branch_id     TEXT,
  p_added_by      TEXT,
  p_added_by_name TEXT,
  p_items         JSONB
) RETURNS TABLE (
  id TEXT, product_id TEXT, product_name TEXT, quantity INT,
  price NUMERIC, subtotal NUMERIC, station TEXT, status TEXT,
  notes TEXT, modifiers JSONB, added_by_name TEXT
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_order   orders%ROWTYPE;
  v_item    JSONB;
  v_pid     TEXT;
  v_qty     INT;
  v_notes   TEXT;
  v_opts    TEXT[];
  v_base    NUMERIC;
  v_pname   TEXT;
  v_station TEXT;
  v_avail   BOOLEAN;
  v_track   BOOLEAN;
  v_stock   INT;
  v_addons  NUMERIC;
  v_mods    JSONB;
  v_found   INT;
  v_price   NUMERIC;
  v_sub     NUMERIC;
  v_new_id  TEXT;
  v_subtotal NUMERIC;
  v_notes_in JSONB;
  v_fu      JSONB;
  v_fu_add  NUMERIC;
  v_fu_mods JSONB;
  v_pairs   INT;
  v_take    BOOLEAN;
BEGIN
  SELECT * INTO v_order FROM orders o WHERE o.id = p_order_id AND o.branch_id = p_branch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found'; END IF;
  IF v_order.status <> 'open' THEN RAISE EXCEPTION 'Cannot add items to a bill that is not open'; END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'No items to add';
  END IF;
  IF jsonb_array_length(p_items) > 50 THEN RAISE EXCEPTION 'Too many lines in one order (max 50)'; END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_pid   := v_item->>'product_id';
    v_qty   := COALESCE((v_item->>'quantity')::int, 1);
    IF v_qty < 1 OR v_qty > 99 THEN RAISE EXCEPTION 'Quantity must be between 1 and 99'; END IF;
    v_notes := NULLIF(left(v_item->>'notes', 300), '');
    v_take  := COALESCE(v_item->'takeaway' = 'true'::jsonb, false);   -- 0072: anything but JSON true is a dine-in line

    SELECT COALESCE(array_agg(val), '{}') INTO v_opts
      FROM jsonb_array_elements_text(COALESCE(v_item->'option_ids', '[]'::jsonb)) AS t(val);

    -- A line the device already sent (offline replay) is not added twice.
    v_new_id := NULLIF(v_item->>'client_id', '');
    IF v_new_id IS NOT NULL THEN
      IF v_new_id !~ '^item-[0-9a-f-]{36}$' THEN RAISE EXCEPTION 'Invalid line id'; END IF;
      IF EXISTS (SELECT 1 FROM order_items oi WHERE oi.id = v_new_id) THEN
        IF EXISTS (SELECT 1 FROM order_items oi WHERE oi.id = v_new_id AND oi.order_id = p_order_id) THEN CONTINUE; END IF;
        RAISE EXCEPTION 'This line is already on another bill';
      END IF;
    END IF;

    SELECT p.price, p.name, COALESCE(NULLIF(p.station, ''), 'kitchen'),
           COALESCE(p.kitchen_status, 'available') = 'available'
             AND COALESCE(p.availability_status, 'available') = 'available',
           COALESCE(p.track_stock, false), COALESCE(p.stock, 0)
      INTO v_base, v_pname, v_station, v_avail, v_track, v_stock
      FROM products p WHERE p.id = v_pid AND p.branch_id = p_branch_id AND p.is_active = true;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product % is not on the menu', v_pid; END IF;
    IF NOT v_avail THEN RAISE EXCEPTION '% is not available right now', v_pname; END IF;
    IF v_track THEN
      -- One guarded update (no row lock held for the whole order: two tills can't deadlock).
      UPDATE products p SET stock = p.stock - v_qty
       WHERE p.id = v_pid AND p.branch_id = p_branch_id AND p.stock >= v_qty;
      IF NOT FOUND THEN
        SELECT p.stock INTO v_stock FROM products p WHERE p.id = v_pid;
        RAISE EXCEPTION 'Only % % left', GREATEST(COALESCE(v_stock, 0), 0), v_pname;
      END IF;
    END IF;


    v_notes_in := COALESCE(NULLIF(v_item->'option_notes', 'null'::jsonb), '{}'::jsonb);
    IF jsonb_typeof(v_notes_in) <> 'object' THEN RAISE EXCEPTION 'Invalid choice notes'; END IF;
    v_addons := 0;
    v_mods   := '[]'::jsonb;
    IF array_length(v_opts, 1) IS NOT NULL THEN
      SELECT COUNT(*), COALESCE(SUM(mo.add_on_price), 0),
             COALESCE(jsonb_agg(jsonb_build_object(
               'groupId', mo.group_id, 'groupName', mg.name,
               'optionId', mo.id, 'optionName', mo.name, 'price', mo.add_on_price)
               || CASE WHEN NOT mg.print_default AND mo.is_default THEN '{"hideOnTicket": true}'::jsonb ELSE '{}'::jsonb END
               || CASE WHEN NULLIF(btrim(v_notes_in->>mo.id), '') IS NULL THEN '{}'::jsonb
                       ELSE jsonb_build_object('note', left(btrim(v_notes_in->>mo.id), 60)) END), '[]'::jsonb)
        INTO v_found, v_addons, v_mods
        FROM modifier_options mo
        JOIN modifier_groups mg ON mg.id = mo.group_id
        JOIN product_modifier_groups pmg ON pmg.group_id = mo.group_id AND pmg.product_id = v_pid
        WHERE mo.id = ANY(v_opts);
      IF v_found <> (SELECT COUNT(DISTINCT x) FROM unnest(v_opts) x) THEN
        RAISE EXCEPTION 'An option chosen for % is not offered for it', v_pname;
      END IF;
    END IF;

    -- Follow-ups: each must answer a follow-up group of a chosen option, once per group.
    v_fu := COALESCE(NULLIF(v_item->'follow_ups', 'null'::jsonb), '[]'::jsonb);
    IF jsonb_typeof(v_fu) <> 'array' OR jsonb_array_length(v_fu) > 30 THEN RAISE EXCEPTION 'Invalid follow-up choices'; END IF;
    IF jsonb_array_length(v_fu) > 0 THEN
      SELECT COUNT(*), COUNT(DISTINCT (par.id, mo.group_id)), COALESCE(SUM(mo.add_on_price), 0),
             COALESCE(jsonb_agg(jsonb_build_object(
               'groupId', mo.group_id, 'groupName', mg.name,
               'optionId', mo.id, 'optionName', mo.name, 'price', mo.add_on_price, 'parentOptionId', par.id)
               || CASE WHEN NOT mg.print_default AND mo.is_default THEN '{"hideOnTicket": true}'::jsonb ELSE '{}'::jsonb END), '[]'::jsonb)
        INTO v_found, v_pairs, v_fu_add, v_fu_mods
        FROM jsonb_array_elements(v_fu) f
        JOIN modifier_options par ON par.id = f->>'parent_id' AND par.id = ANY(v_opts)
        JOIN modifier_options mo  ON mo.id = f->>'option_id' AND mo.group_id = ANY(par.follow_up_group_ids)
        JOIN modifier_groups mg   ON mg.id = mo.group_id AND mg.branch_id = p_branch_id;
      IF v_found <> jsonb_array_length(v_fu) OR v_pairs <> v_found THEN
        RAISE EXCEPTION 'A choice made for % is not offered for it', v_pname;
      END IF;
      v_addons := v_addons + v_fu_add;
      v_mods   := v_mods || v_fu_mods;
    END IF;

    v_price  := v_base + v_addons;
    v_sub    := v_price * v_qty;
    v_new_id := COALESCE(v_new_id, 'item-' || substr(public._random_token(), 1, 24));

    INSERT INTO order_items(
      id, order_id, product_id, product_name, quantity, price, subtotal,
      notes, modifiers, status, added_by, added_by_name, station, branch_id, paid, stock_taken, takeaway)
    VALUES (
      v_new_id, p_order_id, v_pid, v_pname, v_qty, v_price, v_sub,
      v_notes, v_mods, 'pending', p_added_by, p_added_by_name, v_station, p_branch_id, false, v_track, v_take);

    RETURN QUERY SELECT v_new_id, v_pid, v_pname, v_qty, v_price, v_sub,
                        v_station, 'pending'::text, v_notes, v_mods, p_added_by_name;
  END LOOP;

  -- Tax stays 0 on an open order (applied at payment), as before.
  SELECT COALESCE(SUM(oi.subtotal), 0) INTO v_subtotal
    FROM order_items oi WHERE oi.order_id = p_order_id AND oi.branch_id = p_branch_id
      AND oi.status IS DISTINCT FROM 'cancelled';
  UPDATE orders SET subtotal = v_subtotal, tax = 0, total = v_subtotal WHERE orders.id = p_order_id;
END; $$;
REVOKE ALL ON FUNCTION public._add_order_items(TEXT, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;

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

-- ROLLBACK (manual): re-run _add_order_items from 0066 and claim_print_jobs from 0065, then
--                    ALTER TABLE public.order_items DROP COLUMN IF EXISTS takeaway;
