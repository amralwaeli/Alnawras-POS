-- ============================================================
-- 0083_shift_delivery_sales.sql
--
-- The day's Grab and foodpanda sales, typed by the cashier on the shift.
-- The delivery companies hold this money and settle it with the restaurant
-- separately, so it is kept on its own: nothing here or in the app adds it to
-- revenue, bills, payment methods, expected cash or total_sales.
--
--   NULL = nobody entered it yet      0 = entered, no sales
--
-- BETWEEN also refuses NaN (Postgres sorts it above every number);
-- NUMERIC(10,2) itself refuses Infinity.
--
-- RLS on shifts is per branch (0032) and its table privileges are not per
-- column, so the new columns need no grants. The close trigger (0078) only
-- looks at status, so these two can also be corrected on a closed shift.
--
-- Additive and idempotent. The app works without it: the delivery parts stay
-- hidden until these columns exist, so it can be applied before or after the
-- matching client.
-- ============================================================

ALTER TABLE public.shifts
  ADD COLUMN IF NOT EXISTS grab_sales      NUMERIC(10,2) CHECK (grab_sales      BETWEEN 0 AND 99999999.99),
  ADD COLUMN IF NOT EXISTS foodpanda_sales NUMERIC(10,2) CHECK (foodpanda_sales BETWEEN 0 AND 99999999.99);

NOTIFY pgrst, 'reload schema';

-- ROLLBACK (manual; loses the amounts entered):
--   ALTER TABLE public.shifts DROP COLUMN IF EXISTS grab_sales, DROP COLUMN IF EXISTS foodpanda_sales;
--   NOTIFY pgrst, 'reload schema';
