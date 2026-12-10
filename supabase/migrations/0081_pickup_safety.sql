-- ============================================================
-- 0081_pickup_safety.sql
--
-- Pickup orders: collection, receipts, link limits, ready email.
--
--   * approve_pickup_payment / reject_pickup_payment(order, branch, actor id,
--     actor name[, reason]): the device's own branch, online pickups only,
--     'pending_verification' -> 'paid' / 'rejected', with an audit row.
--     Approving stores orders.approved_total: the bill with tax, as the
--     customer paid it at that moment. Approving an open pickup that is already
--     'paid' re-checks it: approved_total is refreshed to the current bill
--     (audit 'pickup.payment_rechecked'), for when the bill changed after
--     approval and Mark Picked answered bill_changed.
--   * _orders_guard_payment_fields trigger: the API roles (anon, authenticated)
--     cannot change payment_status, approved_total, ready_email_sent_at, or a
--     pickup's customer_email, and a new row may only start 'unpaid' or
--     'pending_verification'. Server functions (SECURITY DEFINER, run as their
--     owner) are not affected.
--   * pickup_mark_picked(order, branch, cashier id, cashier name): the device's
--     own branch only. An open pickup is collected only once its payment_status
--     is 'paid'; it then closes through pay_order (9-arg, 0079) with
--     p_expected_total = approved_total, so it gets an order_payments row
--     (online = 'qr', else 'cash'), the branch's tax and a total that matches
--     the payments, and a bill changed after approval is refused (bill_changed).
--     "Mark Picked" in the app calls this.
--   * _pickup_close_out trigger: whichever path completes a pickup (pay_order,
--     split by item, void), it is marked 'picked' and its link closes. A pickup
--     with a total above 0 cannot be completed without a payment row.
--   * merge_orders: refuses a bill whose payment_status is not 'unpaid'
--     (0060 only refused 'pending_verification'). Same body otherwise.
--   * pickup-receipts bucket: 2 MB, JPEG/PNG/WebP. New uploads go to
--     "<link token>/<random>.<ext>" and are accepted only while that link is
--     open, up to 5 files per link. Files already stored stay readable.
--   * pickup_submit: the receipt must be one of this link's files; at most 30
--     lines and 100 items per pickup order. A link still takes one order only.
--   * orders.ready_email_sent_at: set through claim_pickup_ready_email() by
--     send-pickup-ready, once per ready pickup of the caller's branch.
--
-- REQUIRES: 0029, 0032, 0060, 0071, 0079. Idempotent.
-- Apply BEFORE deploying the matching client and edge function.
-- ============================================================

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS ready_email_sent_at TIMESTAMPTZ;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS approved_total NUMERIC(12,2);

-- ── Payment fields: written by server functions only ─────────
-- Not SECURITY DEFINER on purpose: current_user is the API role for a direct
-- write, and the function owner inside a SECURITY DEFINER function.
CREATE OR REPLACE FUNCTION public._orders_guard_payment_fields() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF COALESCE(NEW.payment_status, 'unpaid') NOT IN ('unpaid', 'pending_verification')
       OR NEW.approved_total IS NOT NULL OR NEW.ready_email_sent_at IS NOT NULL THEN
      RAISE EXCEPTION 'This change needs the latest app version. Please reload the app.' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NEW.payment_status IS DISTINCT FROM OLD.payment_status
     OR NEW.approved_total IS DISTINCT FROM OLD.approved_total
     OR NEW.ready_email_sent_at IS DISTINCT FROM OLD.ready_email_sent_at
     OR (OLD.order_type = 'pickup' AND NEW.customer_email IS DISTINCT FROM OLD.customer_email) THEN
    RAISE EXCEPTION 'This change needs the latest app version. Please reload the app.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS trg_orders_guard_payment_fields ON public.orders;
CREATE TRIGGER trg_orders_guard_payment_fields BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public._orders_guard_payment_fields();

-- ── Online payment check ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.approve_pickup_payment(
  p_order_id TEXT, p_branch_id TEXT, p_actor_id TEXT, p_actor_name TEXT
) RETURNS NUMERIC
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_o     orders%ROWTYPE;
  v_set   branch_settings%ROWTYPE;
  v_sub   NUMERIC;
  v_total NUMERIC;
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);
  SELECT * INTO v_o FROM orders WHERE id = p_order_id AND branch_id = p_branch_id
     AND order_type = 'pickup' AND pickup_pay_type = 'online' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Online pickup order not found'; END IF;
  IF v_o.status <> 'open' OR v_o.payment_status IS NULL OR v_o.payment_status NOT IN ('pending_verification', 'paid') THEN
    RAISE EXCEPTION 'This payment is not waiting for a check';
  END IF;
  SELECT COALESCE(SUM(subtotal), 0) INTO v_sub FROM order_items
   WHERE order_id = p_order_id AND status IS DISTINCT FROM 'cancelled';
  SELECT * INTO v_set FROM branch_settings WHERE branch_id = p_branch_id;
  -- As pay_order with no discount: exclusive tax is added, inclusive tax is already inside.
  v_total := v_sub + CASE WHEN COALESCE(v_set.tax_enabled, false) AND COALESCE(v_set.tax_rate, 0) > 0
                           AND NOT COALESCE(v_set.tax_inclusive, false) AND v_sub > 0
                          THEN round(v_sub * v_set.tax_rate / 100, 2) ELSE 0 END;
  UPDATE orders SET payment_status = 'paid', approved_total = v_total WHERE id = p_order_id;
  INSERT INTO audit_logs(id, action, entity, entity_id, user_id, user_name, branch_id, details)
    VALUES ('aud-' || substr(public._random_token(), 1, 20),
            CASE WHEN v_o.payment_status = 'paid' THEN 'pickup.payment_rechecked' ELSE 'pickup.payment_approved' END,
            'order', p_order_id, p_actor_id, left(p_actor_name, 100), p_branch_id,
            jsonb_build_object('approved_total', v_total, 'previous_total', v_o.approved_total));
  RETURN v_total;
END; $$;
REVOKE ALL ON FUNCTION public.approve_pickup_payment(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_pickup_payment(TEXT, TEXT, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.reject_pickup_payment(
  p_order_id TEXT, p_branch_id TEXT, p_actor_id TEXT, p_actor_name TEXT, p_reason TEXT DEFAULT NULL
) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);
  UPDATE orders SET payment_status = 'rejected'
   WHERE id = p_order_id AND branch_id = p_branch_id AND order_type = 'pickup' AND pickup_pay_type = 'online'
     AND status = 'open' AND payment_status = 'pending_verification';
  IF NOT FOUND THEN RAISE EXCEPTION 'This payment is not waiting for a check'; END IF;
  INSERT INTO audit_logs(id, action, entity, entity_id, user_id, user_name, branch_id, details)
    VALUES ('aud-' || substr(public._random_token(), 1, 20), 'pickup.payment_rejected', 'order', p_order_id,
            p_actor_id, left(p_actor_name, 100), p_branch_id, jsonb_build_object('reason', left(p_reason, 300)));
END; $$;
REVOKE ALL ON FUNCTION public.reject_pickup_payment(TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reject_pickup_payment(TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- ── Ready email: claimed once, by a device of the order's branch ──
-- Returns the recipient, or NULL (not this branch's ready pickup, or already emailed).
CREATE OR REPLACE FUNCTION public.claim_pickup_ready_email(p_order_id TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_branch TEXT := public.current_device_branch();
  v_r      JSONB;
BEGIN
  IF v_branch IS NULL THEN
    RAISE EXCEPTION 'This device is not signed in to a branch.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE orders SET ready_email_sent_at = NOW()
   WHERE id = p_order_id AND branch_id = v_branch AND order_type = 'pickup'
     AND pickup_status = 'ready' AND ready_email_sent_at IS NULL
  RETURNING jsonb_build_object('customer_email', customer_email, 'customer_name', customer_name,
                               'bill_number', bill_number) INTO v_r;
  RETURN v_r;
END; $$;
REVOKE ALL ON FUNCTION public.claim_pickup_ready_email(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_pickup_ready_email(TEXT) TO authenticated;

-- ── Completing a pickup: payment row required, link closed ───
CREATE OR REPLACE FUNCTION public._pickup_close_out() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.order_type = 'pickup' AND NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed' THEN
    IF COALESCE(NEW.total, 0) > 0 AND NOT EXISTS (SELECT 1 FROM order_payments WHERE order_id = NEW.id) THEN
      RAISE EXCEPTION 'Take the payment before completing this pickup order';
    END IF;
    NEW.pickup_status := 'picked';
    UPDATE pickup_tokens SET active = false, status = 'completed' WHERE order_id = NEW.id;
  END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public._pickup_close_out() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_pickup_close_out ON public.orders;
CREATE TRIGGER trg_pickup_close_out BEFORE UPDATE OF status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public._pickup_close_out();

-- ── Mark Picked ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.pickup_mark_picked(
  p_order_id TEXT, p_branch_id TEXT, p_cashier_id TEXT, p_cashier_name TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_o orders%ROWTYPE;
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);
  SELECT * INTO v_o FROM orders WHERE id = p_order_id AND branch_id = p_branch_id AND order_type = 'pickup' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pickup order not found'; END IF;
  IF v_o.status <> 'open' THEN RAISE EXCEPTION 'This pickup order is already closed'; END IF;
  IF v_o.payment_status IS DISTINCT FROM 'paid' THEN
    RAISE EXCEPTION 'Payment is not confirmed yet. Approve the receipt or collect the payment first.';
  END IF;
  -- 0079's 9-arg form: a bill changed since approval is refused (bill_changed), so the
  -- QR takings never exceed what was checked. approved_total NULL (approved before 0081) = no check.
  RETURN public.pay_order(p_order_id, p_branch_id,
    jsonb_build_array(jsonb_build_object('method', CASE WHEN v_o.pickup_pay_type = 'online' THEN 'qr' ELSE 'cash' END)),
    0, p_cashier_id, p_cashier_name, NULL::uuid, 0, v_o.approved_total);
END; $$;
REVOKE ALL ON FUNCTION public.pickup_mark_picked(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pickup_mark_picked(TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- ── Receipts bucket ──────────────────────────────────────────
UPDATE storage.buckets
   SET file_size_limit = 2097152,   -- 2 MB (the page sends a 1280 px JPEG)
       allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']
 WHERE id = 'pickup-receipts';

-- "<open link token>/<random hex>.<ext>", at most 5 files per link.
CREATE OR REPLACE FUNCTION public.pickup_receipt_path_ok(p_name TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(p_name ~ '^[0-9a-f]{64}/[0-9a-f]{16,64}\.(jpg|png|webp)$', false)
     AND EXISTS (SELECT 1 FROM pickup_tokens t
                  WHERE t.token = split_part(p_name, '/', 1) AND t.active AND t.status = 'new'
                    AND (t.expires_at IS NULL OR t.expires_at > NOW()))
     AND (SELECT COUNT(*) FROM storage.objects o
           WHERE o.bucket_id = 'pickup-receipts' AND o.name LIKE split_part(p_name, '/', 1) || '/%') < 5;
$$;
REVOKE ALL ON FUNCTION public.pickup_receipt_path_ok(TEXT) FROM PUBLIC;
-- The upload policy runs as the uploader, so anon needs EXECUTE (without it: permission denied).
GRANT EXECUTE ON FUNCTION public.pickup_receipt_path_ok(TEXT) TO anon, authenticated;

DROP POLICY IF EXISTS "pickup_receipts_insert" ON storage.objects;
CREATE POLICY "pickup_receipts_insert" ON storage.objects FOR INSERT TO anon, authenticated
  WITH CHECK (bucket_id = 'pickup-receipts' AND public.pickup_receipt_path_ok(name));

-- ── pickup_submit: 0029 + this link's receipt + size caps ────
-- p_details: {customerName, customerPhone, customerEmail, method, payType, receiptUrl}
CREATE OR REPLACE FUNCTION public.pickup_submit(p_token TEXT, p_details JSONB, p_items JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_t      pickup_tokens%ROWTYPE;
  v_name   TEXT := btrim(p_details->>'customerName');
  v_phone  TEXT := btrim(p_details->>'customerPhone');
  v_email  TEXT := NULLIF(btrim(p_details->>'customerEmail'), '');
  v_method TEXT := p_details->>'method';
  v_pay    TEXT := p_details->>'payType';
  v_rcpt   TEXT := NULLIF(btrim(p_details->>'receiptUrl'), '');
  v_order  TEXT;
  v_bill   TEXT;
  v_total  NUMERIC;
  v_rname  TEXT;
BEGIN
  SELECT * INTO v_t FROM pickup_tokens WHERE token = p_token AND active FOR UPDATE;
  IF NOT FOUND OR (v_t.expires_at IS NOT NULL AND v_t.expires_at < NOW()) THEN
    RAISE EXCEPTION 'This pickup link is no longer valid.';
  END IF;
  IF v_t.status <> 'new' THEN RAISE EXCEPTION 'An order has already been placed with this link.'; END IF;
  IF NOT public._branch_open(v_t.branch_id) THEN RAISE EXCEPTION 'Ordering is not available right now.'; END IF;

  IF jsonb_typeof(p_items) = 'array' AND (jsonb_array_length(p_items) > 30 OR
     (SELECT COALESCE(SUM(COALESCE((e->>'quantity')::int, 1)), 0) FROM jsonb_array_elements(p_items) e) > 100) THEN
    RAISE EXCEPTION 'This order is too large for a pickup link (up to 30 lines and 100 items). Please call the restaurant.';
  END IF;

  IF v_name IS NULL OR length(v_name) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Please enter your name.'; END IF;
  IF v_phone IS NULL OR v_phone !~ '^\+?[0-9 ()-]{6,20}$' THEN RAISE EXCEPTION 'Please enter a valid phone number.'; END IF;
  IF v_email IS NOT NULL AND (length(v_email) > 200 OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') THEN
    RAISE EXCEPTION 'Please enter a valid email address.';
  END IF;
  IF v_method IS NULL OR v_method NOT IN ('grab', 'lalamove', 'self') THEN RAISE EXCEPTION 'Please choose a pickup method.'; END IF;
  IF v_pay IS NULL OR v_pay NOT IN ('cash', 'online') THEN RAISE EXCEPTION 'Please choose a payment option.'; END IF;
  -- The receipt must be a file uploaded under THIS link in this project's receipts bucket.
  IF v_rcpt IS NOT NULL THEN
    v_rname := substring(v_rcpt FROM '^https://[a-z0-9-]+\.supabase\.co/storage/v1/object/public/pickup-receipts/([0-9a-f]{64}/[0-9a-f]{16,64}\.(?:jpg|png|webp))$');
    IF v_rname IS NULL OR split_part(v_rname, '/', 1) <> p_token OR NOT EXISTS (
         SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'pickup-receipts' AND o.name = v_rname) THEN
      RAISE EXCEPTION 'Invalid receipt file.';
    END IF;
  END IF;
  IF v_pay = 'online' AND v_rcpt IS NULL THEN RAISE EXCEPTION 'Please upload your payment receipt.'; END IF;

  v_order := 'order-' || substr(public._random_token(), 1, 24);
  v_bill  := public._next_bill_number(v_t.branch_id, 'pickup');
  INSERT INTO orders(
    id, table_id, table_number, status, order_type, branch_id, waiters, bill_number,
    subtotal, tax, total, pickup_method, pickup_status, pickup_pay_type,
    customer_name, customer_phone, customer_email, payment_status, payment_receipt_url)
  VALUES (
    v_order, NULL, 0, 'open', 'pickup', v_t.branch_id, '[]'::jsonb, v_bill,
    0, 0, 0, v_method, 'preparing', v_pay,
    v_name, v_phone, v_email,
    CASE WHEN v_pay = 'online' THEN 'pending_verification' ELSE 'unpaid' END, v_rcpt);

  PERFORM public._add_order_items(v_order, v_t.branch_id, 'pickup-customer', v_name, p_items);

  UPDATE pickup_tokens SET order_id = v_order, status = 'ordered' WHERE id = v_t.id;
  INSERT INTO audit_logs(id, action, entity, entity_id, user_id, user_name, branch_id, details)
    VALUES ('aud-' || substr(public._random_token(), 1, 20), 'pickup.order_submitted', 'order', v_order,
            NULL, NULL, v_t.branch_id, jsonb_build_object('method', v_method, 'payType', v_pay, 'customer', v_name));

  SELECT o.total INTO v_total FROM orders o WHERE o.id = v_order;
  RETURN jsonb_build_object('order_id', v_order, 'bill_number', v_bill, 'total', v_total);
END; $$;
REVOKE ALL ON FUNCTION public.pickup_submit(TEXT, JSONB, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pickup_submit(TEXT, JSONB, JSONB) TO anon, authenticated;

-- ── merge_orders: 0060 with the payment-state check widened ──
CREATE OR REPLACE FUNCTION public.merge_orders(
  p_branch_id TEXT, p_from_order_id TEXT, p_into_order_id TEXT, p_actor_name TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
  v_from   orders%ROWTYPE;
  v_into   orders%ROWTYPE;
  v_moved  INT;
  v_sub    NUMERIC;
  v_group  TEXT;
  v_label  TEXT;
BEGIN
  PERFORM public._assert_device_branch(p_branch_id);
  IF p_from_order_id IS NOT DISTINCT FROM p_into_order_id THEN
    RAISE EXCEPTION 'Choose a different bill';
  END IF;

  -- Lock both bills in id order so two opposite merges cannot deadlock.
  PERFORM 1 FROM orders WHERE id IN (p_from_order_id, p_into_order_id) AND branch_id = p_branch_id
    ORDER BY id FOR UPDATE;
  SELECT * INTO v_from FROM orders WHERE id = p_from_order_id AND branch_id = p_branch_id;
  SELECT * INTO v_into FROM orders WHERE id = p_into_order_id AND branch_id = p_branch_id;
  IF v_from.id IS NULL OR v_into.id IS NULL THEN RAISE EXCEPTION 'Order not found'; END IF;
  IF v_from.status <> 'open' OR v_into.status <> 'open' THEN RAISE EXCEPTION 'Both bills must be open'; END IF;

  IF EXISTS (SELECT 1 FROM order_payments WHERE order_id IN (p_from_order_id, p_into_order_id))
     OR EXISTS (SELECT 1 FROM order_items WHERE order_id IN (p_from_order_id, p_into_order_id) AND paid) THEN
    RAISE EXCEPTION 'A bill that is partly paid cannot be merged — finish the split first';
  END IF;
  -- 0081: any online-payment state (waiting, approved, rejected) stays on its own bill.
  IF COALESCE(v_from.payment_status, 'unpaid') <> 'unpaid' OR COALESCE(v_into.payment_status, 'unpaid') <> 'unpaid' THEN
    RAISE EXCEPTION 'A bill with an online payment cannot be merged';
  END IF;

  UPDATE order_items SET order_id = p_into_order_id WHERE order_id = p_from_order_id;
  GET DIAGNOSTICS v_moved = ROW_COUNT;
  UPDATE loyalty_transactions SET order_id = p_into_order_id WHERE order_id = p_from_order_id;
  UPDATE debt_entries         SET order_id = p_into_order_id WHERE order_id = p_from_order_id;

  -- Totals as every other item change (void_order_item): open bill, tax 0, discount kept.
  SELECT COALESCE(SUM(subtotal), 0) INTO v_sub FROM order_items
    WHERE order_id = p_into_order_id AND status IS DISTINCT FROM 'cancelled';
  UPDATE orders SET subtotal = v_sub, tax = 0, total = v_sub,
    waiters = COALESCE((
      SELECT jsonb_agg(DISTINCT w) FROM (
        SELECT jsonb_array_elements(CASE WHEN jsonb_typeof(v_into.waiters) = 'array' THEN v_into.waiters ELSE '[]' END) w
        UNION ALL
        SELECT jsonb_array_elements(CASE WHEN jsonb_typeof(v_from.waiters) = 'array' THEN v_from.waiters ELSE '[]' END)) x),
      '[]'::jsonb)
    WHERE id = p_into_order_id;

  -- Free the from table, unless both bills sit on the same table.
  IF v_from.table_id IS NOT NULL AND v_from.table_id IS DISTINCT FROM v_into.table_id THEN
    UPDATE tables SET status = 'available', current_order_id = NULL, ordering_enabled = false, needs_waiter = false
      WHERE id = v_from.table_id;
    SELECT id INTO v_group FROM order_groups WHERE table_id = v_from.table_id AND status = 'active';
    IF v_group IS NOT NULL THEN
      UPDATE guest_sessions SET status = 'closed' WHERE group_id = v_group;
      UPDATE order_groups   SET status = 'closed', closed_at = NOW() WHERE id = v_group;
    END IF;
    UPDATE qr_sessions SET active = false, last_activity_at = NOW() WHERE table_id = v_from.table_id;
  END IF;
  IF v_into.table_id IS NOT NULL AND v_into.order_type = 'dine-in' THEN
    UPDATE tables SET status = 'occupied', current_order_id = p_into_order_id WHERE id = v_into.table_id;
  END IF;

  -- Each part: the bill's merged names without 'Merged: ', else its own name.
  v_label := left('Merged: ' ||
    COALESCE(regexp_replace(v_into.merged_label, '^Merged: ', ''),
      CASE v_into.order_type WHEN 'dine-in' THEN 'Table ' || v_into.table_number
        WHEN 'takeaway' THEN 'Takeaway' || COALESCE(' #' || NULLIF(v_into.bill_number, ''), '')
        WHEN 'pickup' THEN 'Pickup' || COALESCE(' #' || NULLIF(v_into.bill_number, ''), '') END, 'Bill')
    || ' + ' ||
    COALESCE(regexp_replace(v_from.merged_label, '^Merged: ', ''),
      CASE v_from.order_type WHEN 'dine-in' THEN 'Table ' || v_from.table_number
        WHEN 'takeaway' THEN 'Takeaway' || COALESCE(' #' || NULLIF(v_from.bill_number, ''), '')
        WHEN 'pickup' THEN 'Pickup' || COALESCE(' #' || NULLIF(v_from.bill_number, ''), '') END, 'Bill'), 500);
  UPDATE orders SET merged_label = v_label WHERE id = p_into_order_id;

  DELETE FROM orders WHERE id = p_from_order_id;

  INSERT INTO audit_logs(id, action, entity, entity_id, user_id, user_name, branch_id, details)
    VALUES ('aud-' || substr(public._random_token(), 1, 20), 'order.merged', 'order', p_into_order_id,
            NULL, left(p_actor_name, 100), p_branch_id,
            jsonb_build_object('from', p_from_order_id, 'from_table', v_from.table_number,
                               'from_type', v_from.order_type, 'from_total', v_from.total, 'moved_items', v_moved));

  RETURN jsonb_build_object('into_order_id', p_into_order_id, 'moved_items', v_moved, 'merged_label', v_label);
END; $$;

REVOKE ALL ON FUNCTION public.merge_orders(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.merge_orders(TEXT, TEXT, TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ============================================================
-- ROLLBACK (manual):
--   DROP TRIGGER IF EXISTS trg_orders_guard_payment_fields ON public.orders;
--   DROP FUNCTION IF EXISTS public._orders_guard_payment_fields();
--   DROP FUNCTION IF EXISTS public.approve_pickup_payment(TEXT, TEXT, TEXT, TEXT);
--   DROP FUNCTION IF EXISTS public.reject_pickup_payment(TEXT, TEXT, TEXT, TEXT, TEXT);
--   DROP FUNCTION IF EXISTS public.claim_pickup_ready_email(TEXT);
--   DROP TRIGGER IF EXISTS trg_pickup_close_out ON public.orders;
--   DROP FUNCTION IF EXISTS public._pickup_close_out();
--   DROP FUNCTION IF EXISTS public.pickup_mark_picked(TEXT, TEXT, TEXT, TEXT);
--   re-run 0029's pickup_submit and 0060's merge_orders;
--   DROP POLICY "pickup_receipts_insert" ON storage.objects;
--   CREATE POLICY "pickup_receipts_insert" ON storage.objects FOR INSERT TO anon, authenticated
--     WITH CHECK (bucket_id = 'pickup-receipts');
--   DROP FUNCTION IF EXISTS public.pickup_receipt_path_ok(TEXT);
--   (bucket limits: see 0012; orders.ready_email_sent_at / approved_total can stay)
-- ============================================================
