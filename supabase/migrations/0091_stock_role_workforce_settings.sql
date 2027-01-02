-- 0091: the Stock role, and two Workforce settings per branch.
--   role 'stock'          a main role or an extra role: its holder sets the stock of the tracked items on
--                         /stock. Widening the lists keeps every existing row and older app versions valid.
--   branch_settings       days_off_per_month: days off an employee can take a month before they cost salary.
--                         pay_day: the day of the next month the salary is handed over (1-28, in every month).
--                         The defaults are what the app did before, so nothing changes until a branch edits them.
--   add_item_stock        adds what came today to a tracked item and returns the new stock. One update, so a
--                         sale at the same moment is not lost. Runs as the caller: RLS decides the branch.
-- Apply BEFORE deploying the matching client. Older clients keep working. REQUIRES: 0032, 0035, 0088. Idempotent.
-- Do NOT re-run 0088 or older after this: their lists do not have 'stock'.

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE public.users ADD CONSTRAINT users_role_check CHECK (role = ANY (ARRAY[
  'admin','cashier','waiter','swaiter','kitchen','hr','juice','shawarma','staff','accounting','manager','supervisor','cancellation','stock']::text[]));
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_extra_roles_valid;
ALTER TABLE public.users ADD CONSTRAINT users_extra_roles_valid CHECK (extra_roles <@ ARRAY[
  'cashier','waiter','swaiter','kitchen','hr','juice','shawarma','staff','accounting','manager','supervisor','cancellation','cashier_adding','takeaway_addon','stock']::text[]);
ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_extra_roles_valid;
ALTER TABLE public.employees ADD CONSTRAINT employees_extra_roles_valid CHECK (extra_roles <@ ARRAY[
  'cashier','waiter','swaiter','kitchen','hr','juice','shawarma','staff','accounting','manager','supervisor','cancellation','cashier_adding','takeaway_addon','stock']::text[]);

ALTER TABLE public.branch_settings
  ADD COLUMN IF NOT EXISTS days_off_per_month INTEGER NOT NULL DEFAULT 2 CHECK (days_off_per_month BETWEEN 0 AND 31),
  ADD COLUMN IF NOT EXISTS pay_day            INTEGER NOT NULL DEFAULT 7 CHECK (pay_day BETWEEN 1 AND 28);

CREATE OR REPLACE FUNCTION public.add_item_stock(p_product_id TEXT, p_qty INT) RETURNS INT
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE v_stock INT;
BEGIN
  IF p_qty IS NULL OR p_qty < 1 OR p_qty > 9999 THEN
    RAISE EXCEPTION 'Enter a whole number from 1 to 9999';
  END IF;
  UPDATE products SET stock = COALESCE(stock, 0) + p_qty
   WHERE id = p_product_id AND is_active AND track_stock
  RETURNING stock INTO v_stock;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This item is not counted any more. Ask the admin to turn on Track stock for it.';
  END IF;
  RETURN v_stock;
END; $$;
REVOKE ALL ON FUNCTION public.add_item_stock(TEXT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_item_stock(TEXT, INT) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ROLLBACK (manual; the old client first, and give every Stock person another role):
--   DROP FUNCTION IF EXISTS public.add_item_stock(TEXT, INT);
--   ALTER TABLE public.branch_settings DROP COLUMN IF EXISTS days_off_per_month, DROP COLUMN IF EXISTS pay_day;
--   re-run users_role_check from 0052, then 0088.
