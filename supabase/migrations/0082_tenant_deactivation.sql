-- ============================================================
-- 0082_tenant_deactivation.sql
--
-- When SmartPos switches a tenant off, the database stops serving it:
--   * a branch with status 'suspended' or 'expired', or
--   * every branch of an organization with status 'suspended'.
-- Switching it back on ('active') restores access. No row is changed or
-- deleted here, and switching off/on changes only the status column.
--
--   * _branch_is_active(branch): the one gate. False when the branch or its
--     organization is not 'active'. A branch id with no registry row stays
--     open (same rule as _branch_open, 0029).
--   * current_device_branch() now returns NULL for a switched-off branch. Every
--     table policy (0032 and later), the storage upload policies, and every
--     staff function (_assert_device_branch, PIN sign-in, print station,
--     reports, pickup-ready email claim) key on it, so a signed-in device or
--     website login loses access on its next request, token or not.
--   * device_tenant_blocked(): true when the signed-in login belongs to a
--     switched-off tenant, so the app can say so instead of "not set up".
--     _assert_device_branch raises that message too.
--   * Customer pages: _branch_open (QR group ordering, pickup) also checks the
--     organization; a guest session of a closed branch no longer resolves
--     (guest_state / guest_submit / guest_call_waiter); pickup receipt uploads,
--     branch_profile and the public menu read are refused for it.
--   * Super admin: unaffected (its policies use is_current_user_super_admin()).
--
-- BEFORE APPLYING, read-only check: no live login may point at a branch that is
-- not active (expect 0 rows unless that tenant is meant to be off):
--   SELECT l.branch_id, b.status, o.status AS org_status FROM branch_logins l
--     JOIN branches b ON b.id = l.branch_id JOIN organizations o ON o.id = b.org_id
--    WHERE b.status <> 'active' OR o.status <> 'active' OR b.contract_end < CURRENT_DATE;
-- Idempotent. Deploy order: this migration, then the set-tenant-password Edge
-- Function (it calls _branch_is_active), then the matching client (the old
-- client keeps working).
-- ============================================================

CREATE OR REPLACE FUNCTION public._branch_is_active(p_branch_id TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT NOT EXISTS (SELECT 1 FROM branches b JOIN organizations o ON o.id = b.org_id
                      WHERE b.id = p_branch_id AND (b.status <> 'active' OR o.status <> 'active'));
$$;
-- Internal: called only by the SECURITY DEFINER functions here (as their owner) and
-- by the set-tenant-password Edge Function (service role, keeps Supabase's default grant).
REVOKE ALL ON FUNCTION public._branch_is_active(TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.current_device_branch()
RETURNS TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT l.branch_id FROM branch_logins l
   WHERE l.auth_uid = auth.uid()::text AND public._branch_is_active(l.branch_id);
$$;

CREATE OR REPLACE FUNCTION public.device_tenant_blocked()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM branch_logins l
                  WHERE l.auth_uid = auth.uid()::text AND NOT public._branch_is_active(l.branch_id));
$$;
REVOKE ALL ON FUNCTION public.device_tenant_blocked() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.device_tenant_blocked() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public._assert_device_branch(p_branch_id TEXT)
RETURNS VOID LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.device_tenant_blocked() THEN
    RAISE EXCEPTION 'This account has been deactivated. Contact SmartPos support.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_branch_id IS NULL OR p_branch_id IS DISTINCT FROM public.current_device_branch() THEN
    RAISE EXCEPTION 'This device is not signed in to that branch.' USING ERRCODE = 'insufficient_privilege';
  END IF;
END; $$;
REVOKE ALL ON FUNCTION public._assert_device_branch(TEXT) FROM PUBLIC, anon, authenticated;

-- ── Customer pages ───────────────────────────────────────────
-- 0029's rule (status + contract_end) plus the organization.
CREATE OR REPLACE FUNCTION public._branch_open(p_branch_id TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public._branch_is_active(p_branch_id) AND COALESCE((
    SELECT b.contract_end IS NULL OR b.contract_end >= CURRENT_DATE
    FROM branches b WHERE b.id = p_branch_id), true);
$$;
REVOKE ALL ON FUNCTION public._branch_open(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public._branch_open(TEXT) TO anon, authenticated;

-- A guest session of a closed branch no longer resolves (guest_state/submit/call_waiter).
CREATE OR REPLACE FUNCTION public._guest(p_session_token TEXT)
RETURNS TABLE (session_id TEXT, guest_label TEXT, group_id TEXT, order_id TEXT,
               table_id TEXT, table_number INT, branch_id TEXT,
               ordering_enabled BOOLEAN, needs_waiter BOOLEAN)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT gs.id, gs.guest_label, og.id, og.order_id, t.id, t.number, t.branch_id,
         COALESCE(t.ordering_enabled, false), COALESCE(t.needs_waiter, false)
  FROM guest_sessions gs
  JOIN order_groups og ON og.id = gs.group_id
  JOIN tables t ON t.id = og.table_id          -- follows the party if the order was moved
  WHERE gs.token = p_session_token AND length(p_session_token) = 64
    AND gs.status = 'active' AND og.status = 'active'
    AND public._branch_open(t.branch_id)
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public._guest(TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.pickup_receipt_path_ok(p_name TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(p_name ~ '^[0-9a-f]{64}/[0-9a-f]{16,64}\.(jpg|png|webp)$', false)
     AND EXISTS (SELECT 1 FROM pickup_tokens t
                  WHERE t.token = split_part(p_name, '/', 1) AND t.active AND t.status = 'new'
                    AND (t.expires_at IS NULL OR t.expires_at > NOW())
                    AND public._branch_open(t.branch_id))
     AND (SELECT COUNT(*) FROM storage.objects o
           WHERE o.bucket_id = 'pickup-receipts' AND o.name LIKE split_part(p_name, '/', 1) || '/%') < 5;
$$;

CREATE OR REPLACE FUNCTION public.branch_profile(p_branch_id TEXT)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'business_name', COALESCE(s.business_name, b.name),
    'currency', COALESCE(s.currency, 'RM'))
  FROM branches b LEFT JOIN branch_settings s ON s.branch_id = b.id
  WHERE b.id = p_branch_id AND public._branch_is_active(b.id);
$$;

-- Public menu: only a branch that is open. Options and product links are read
-- through their parent rows, whose policies below already apply.
DROP POLICY IF EXISTS menu_public_read ON products;
CREATE POLICY menu_public_read ON products FOR SELECT TO anon USING (is_active AND public._branch_open(branch_id));
DROP POLICY IF EXISTS menu_public_read ON categories;
CREATE POLICY menu_public_read ON categories FOR SELECT TO anon USING (is_active AND public._branch_open(branch_id));
DROP POLICY IF EXISTS menu_public_read ON modifier_groups;
CREATE POLICY menu_public_read ON modifier_groups FOR SELECT TO anon USING (is_active AND public._branch_open(branch_id));

NOTIFY pgrst, 'reload schema';

-- ============================================================
-- ROLLBACK (manual; reopens switched-off tenants):
--   CREATE OR REPLACE FUNCTION public.current_device_branch() RETURNS TEXT
--     LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
--     SELECT branch_id FROM branch_logins WHERE auth_uid = auth.uid()::text; $$;
--   re-run 0031's _assert_device_branch, 0029's _branch_open and _guest,
--   0081's pickup_receipt_path_ok, 0034's branch_profile and 0032's
--   menu_public_read policies (products, categories, modifier_groups);
--   REVOKE ALL ON FUNCTION public._branch_open(TEXT) FROM anon, authenticated;
--   redeploy set-tenant-password without the _branch_is_active call (it fails once dropped);
--   last:
--   DROP FUNCTION public.device_tenant_blocked(); DROP FUNCTION public._branch_is_active(TEXT);
-- ============================================================
