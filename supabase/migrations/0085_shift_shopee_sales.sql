-- ============================================================
-- 0085_shift_shopee_sales.sql
--
-- The day's Shopee sales, typed by the cashier on the shift, next to Grab and
-- foodpanda (0083) and kept apart the same way: nothing adds it to revenue,
-- bills, payment methods, expected cash or total_sales.
--
--   NULL = nobody entered it yet      0 = entered, no sales
--
-- Same column, CHECK, RLS and grants as 0083 (RLS on shifts is per branch, its
-- privileges are not per column). 0083 changed no function or view.
--
-- Additive and idempotent. Apply it BEFORE the matching client: that client
-- reads the three columns together, and hides the delivery apps in Reports
-- while one of them is missing.
-- ============================================================

ALTER TABLE public.shifts
  ADD COLUMN IF NOT EXISTS shopee_sales NUMERIC(10,2) CHECK (shopee_sales BETWEEN 0 AND 99999999.99);

NOTIFY pgrst, 'reload schema';

-- ROLLBACK (manual; loses the amounts entered):
--   ALTER TABLE public.shifts DROP COLUMN IF EXISTS shopee_sales;
--   NOTIFY pgrst, 'reload schema';
