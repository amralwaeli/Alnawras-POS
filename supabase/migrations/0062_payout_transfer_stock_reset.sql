-- ============================================================
-- 0062_payout_transfer_stock_reset.sql
--
-- 1. expenses.payment_method: a shift pay-out paid by online transfer is saved
--    with from_drawer = false, payment_method = 'transfer'. Nullable, so old rows
--    and old app inserts stay valid. The expenses RLS policy (0032 branch_policy)
--    checks branch_id only, and no RPC/trigger writes expenses, so nothing else changes.
--
-- 2. Closing a shift puts the branch's station "unavailable" dishes back on sale.
--    Only KitchenView (kitchen / juice / shawarma stations) writes these two
--    columns to a non-'available' value; product add/import write 'available'.
--    Stock-at-0 sold-out is computed from track_stock/stock (0035 _sold_out_ids),
--    never stored here, so this reset cannot undo it. products is in the realtime
--    publication (0043), so tablets see the change.
-- ============================================================

ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS payment_method TEXT CHECK (payment_method IN ('cash', 'transfer'));

CREATE OR REPLACE FUNCTION public._shift_close_resets_availability() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE products SET kitchen_status = 'available', availability_status = 'available'
   WHERE branch_id = NEW.branch_id
     AND (kitchen_status IN ('out-of-stock', 'finished') OR availability_status IN ('out-of-stock', 'finished'));
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public._shift_close_resets_availability() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS shifts_close_resets_availability ON public.shifts;
CREATE TRIGGER shifts_close_resets_availability AFTER UPDATE OF status ON public.shifts
  FOR EACH ROW WHEN (OLD.status = 'open' AND NEW.status = 'closed')
  EXECUTE FUNCTION public._shift_close_resets_availability();

-- ROLLBACK (manual):
--   DROP TRIGGER IF EXISTS shifts_close_resets_availability ON public.shifts;
--   DROP FUNCTION IF EXISTS public._shift_close_resets_availability();
--   ALTER TABLE public.expenses DROP COLUMN IF EXISTS payment_method;
