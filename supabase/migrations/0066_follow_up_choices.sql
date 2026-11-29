-- ============================================================
-- 0066_follow_up_choices.sql
--
-- 1. modifier_options.follow_up_group_ids: after this choice, also ask these groups
--    (e.g. the free drink of a set meal → Ice, Sugar). The follow-up groups need not be
--    linked to the product.
-- 2. modifier_groups.print_default: false = the group's default choice ("Normal ice")
--    is not printed on tickets, so a plain drink stays one line.
-- 3. _add_order_items (superset of 0035) takes, per line, besides option_ids:
--      follow_ups   [{option_id, parent_id}]  one choice per follow-up group of a chosen option
--      option_notes {optionId: "note"}        a note for one chosen option (≤ 60 chars)
--    and snapshots them into order_items.modifiers: follow-ups carry parentOptionId,
--    the note sits on its option as note, a hidden default carries hideOnTicket.
--    Follow-up add-on prices are charged like any other choice.
--
-- Additive: old apps send neither field and get exactly the 0035 behaviour (no
-- follow-ups, defaults printed). Apply BEFORE deploying the matching client.
-- RLS: new columns on tables whose policies are row-level and grants table-level (0032).
-- ============================================================

ALTER TABLE public.modifier_options ADD COLUMN IF NOT EXISTS follow_up_group_ids TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE public.modifier_groups  ADD COLUMN IF NOT EXISTS print_default BOOLEAN NOT NULL DEFAULT true;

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
      notes, modifiers, status, added_by, added_by_name, station, branch_id, paid, stock_taken)
    VALUES (
      v_new_id, p_order_id, v_pid, v_pname, v_qty, v_price, v_sub,
      v_notes, v_mods, 'pending', p_added_by, p_added_by_name, v_station, p_branch_id, false, v_track);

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
