-- ============================================================
-- 0080_one_open_bill_per_table.sql
--
-- A table has at most one open dine-in bill. Before this, the first send for a table inserted
-- the bill from the device and then marked the table in a second call, so two waiters sending
-- the first round at the same moment (or an offline bill replaying onto a table opened online
-- meanwhile) could leave two open bills on one table, one of them not shown on the table.
--
--   * A partial unique index: one open dine-in bill per table_id.
--   * open_table_bill(branch, table, order_id, waiters): the first send. Under the table's row
--     lock it returns the table's open bill if it has one, else creates the bill (with the
--     device's id), and marks the table occupied with it, all in one transaction. It returns
--     the bill id: a different id than the one sent means "added to the bill already open".
--     A bill with the sent id that already exists (a queue replay) is returned as it is.
--   * guest_submit (QR ordering) opens its bill the same way.
--   * A trigger gives the plain insert of an older app a clear message instead of the index's:
--     "Table 5 already has an open bill. Refresh the tables and send again." (code P0001, so the
--     app shows it as written; an older app's offline replay then reports it instead of carrying on).
--     Two inserts at the same instant still meet the index itself (23505).
--
-- If any table has two open dine-in bills already, this migration stops (nothing is changed)
-- and lists them: close or merge them first, then run it again. Idempotent.
-- Apply BEFORE deploying the matching client (old clients keep working, see above).
-- ============================================================

DO $$
DECLARE v_dups TEXT;
BEGIN
  SELECT string_agg(format('table %s (#%s): %s', table_id, table_number, ids), '; ') INTO v_dups FROM (
    SELECT table_id, min(table_number) AS table_number, string_agg(id, ', ' ORDER BY id) AS ids FROM orders
    WHERE status = 'open' AND table_id IS NOT NULL AND COALESCE(order_type, 'dine-in') = 'dine-in'
    GROUP BY table_id HAVING count(*) > 1) d;
  IF v_dups IS NOT NULL THEN
    RAISE EXCEPTION 'Some tables have more than one open bill. Close or merge them, then run 0080 again: %', v_dups;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS orders_one_open_bill_per_table ON orders (table_id)
  WHERE status = 'open' AND table_id IS NOT NULL AND COALESCE(order_type, 'dine-in') = 'dine-in';

-- The index's error, worded for staff (an older app shows it as it is).
CREATE OR REPLACE FUNCTION public._one_open_bill_per_table() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF COALESCE(NEW.order_type, 'dine-in') = 'dine-in' AND EXISTS (
       SELECT 1 FROM orders WHERE table_id = NEW.table_id AND status = 'open'
         AND COALESCE(order_type, 'dine-in') = 'dine-in' AND id <> NEW.id) THEN
    RAISE EXCEPTION 'Table % already has an open bill. Refresh the tables and send again.', NEW.table_number;
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS orders_one_open_bill_per_table ON orders;
CREATE TRIGGER orders_one_open_bill_per_table BEFORE INSERT OR UPDATE OF table_id, status, order_type ON orders
  FOR EACH ROW WHEN (NEW.status = 'open' AND NEW.table_id IS NOT NULL)
  EXECUTE FUNCTION public._one_open_bill_per_table();

-- Internal: the table's open bill, else a new one with p_order_id (NULL: a new id); the table
-- is marked occupied with it. Callers check who may use the branch.
CREATE OR REPLACE FUNCTION public._open_table_bill(p_branch_id TEXT, p_table_id TEXT, p_order_id TEXT, p_waiters JSONB)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_t  tables%ROWTYPE;
  v_id TEXT;
BEGIN
  -- A replay of a bill this device already created: that bill (a closed one is refused by the items call).
  IF p_order_id IS NOT NULL AND EXISTS (SELECT 1 FROM orders WHERE id = p_order_id AND branch_id = p_branch_id) THEN
    RETURN p_order_id;
  END IF;

  -- One first send per table at a time: the second waits here, then finds the first one's bill.
  SELECT * INTO v_t FROM tables WHERE id = p_table_id AND branch_id = p_branch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Table not found'; END IF;

  SELECT id INTO v_id FROM orders
    WHERE table_id = p_table_id AND status = 'open' AND COALESCE(order_type, 'dine-in') = 'dine-in';
  IF v_id IS NULL THEN
    v_id := COALESCE(p_order_id, 'order-' || substr(public._random_token(), 1, 24));
    BEGIN
      INSERT INTO orders(id, table_id, table_number, status, order_type, branch_id, waiters, subtotal, tax, total)
        VALUES (v_id, p_table_id, v_t.number, 'open', 'dine-in', p_branch_id,
                CASE WHEN jsonb_typeof(p_waiters) = 'array' THEN p_waiters ELSE '[]'::jsonb END, 0, 0, 0);
    EXCEPTION WHEN unique_violation OR raise_exception THEN
      -- An insert that does not take the table lock (an older app) won the race (the index, or the trigger
      -- above once it committed): join its bill. Anything else is raised again.
      SELECT id INTO v_id FROM orders
        WHERE table_id = p_table_id AND status = 'open' AND COALESCE(order_type, 'dine-in') = 'dine-in';
      IF v_id IS NULL THEN RAISE; END IF;
    END;
  END IF;

  UPDATE tables SET status = 'occupied', current_order_id = v_id WHERE id = p_table_id;
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public._open_table_bill(TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.open_table_bill(p_branch_id TEXT, p_table_id TEXT, p_order_id TEXT, p_waiters JSONB DEFAULT '[]'::jsonb)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);
  RETURN public._open_table_bill(p_branch_id, p_table_id, p_order_id, p_waiters);
END; $$;
REVOKE ALL ON FUNCTION public.open_table_bill(TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_table_bill(TEXT, TEXT, TEXT, JSONB) TO authenticated;

-- ── guest_submit: 0029 body; the bill is opened by _open_table_bill (joins the table's open bill) ──
CREATE OR REPLACE FUNCTION public.guest_submit(p_session_token TEXT, p_items JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_g      RECORD;
  v_order  TEXT;
  v_open   BOOLEAN;
BEGIN
  SELECT * INTO v_g FROM public._guest(p_session_token);
  IF NOT FOUND THEN RAISE EXCEPTION 'This table session has ended. Please scan the table QR again.'; END IF;
  IF NOT public._branch_open(v_g.branch_id) THEN RAISE EXCEPTION 'Ordering is not available right now.'; END IF;
  IF NOT v_g.ordering_enabled THEN RAISE EXCEPTION 'Ordering is not switched on for this table yet. Please ask your waiter.'; END IF;
  IF (SELECT COUNT(*) FROM order_items oi WHERE oi.added_by = v_g.session_id
        AND oi.created_at > NOW() - interval '1 minute') >= 40 THEN
    RAISE EXCEPTION 'Please wait a moment before ordering more.';
  END IF;

  -- Serialise the party's first order so two phones can't open two bills.
  PERFORM 1 FROM order_groups WHERE id = v_g.group_id FOR UPDATE;
  SELECT og.order_id INTO v_order FROM order_groups og WHERE og.id = v_g.group_id;
  SELECT o.status = 'open' INTO v_open FROM orders o WHERE o.id = v_order;

  IF v_order IS NULL OR NOT COALESCE(v_open, false) THEN
    -- Join the bill staff already opened at this table, else start one.
    v_order := public._open_table_bill(v_g.branch_id, v_g.table_id, NULL, '[]'::jsonb);
    UPDATE order_groups SET order_id = v_order WHERE id = v_g.group_id;
  END IF;

  PERFORM public._add_order_items(v_order, v_g.branch_id, v_g.session_id, v_g.guest_label, p_items);
  UPDATE tables SET status = 'occupied', current_order_id = v_order WHERE id = v_g.table_id;
  UPDATE guest_sessions SET last_seen = NOW() WHERE token = p_session_token;

  RETURN public.guest_state(p_session_token);
END; $$;

NOTIFY pgrst, 'reload schema';

-- ROLLBACK (manual, after deploying the old client):
--   DROP FUNCTION public.open_table_bill(TEXT, TEXT, TEXT, JSONB); re-run guest_submit from 0029;
--   DROP FUNCTION public._open_table_bill(TEXT, TEXT, TEXT, JSONB);
--   DROP TRIGGER orders_one_open_bill_per_table ON orders; DROP FUNCTION public._one_open_bill_per_table();
--   DROP INDEX orders_one_open_bill_per_table;
