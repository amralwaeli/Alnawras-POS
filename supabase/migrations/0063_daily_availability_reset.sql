-- ============================================================
-- 0063_daily_availability_reset.sql
--
-- Station "unavailable" marks (products.kitchen_status / availability_status
-- 'out-of-stock' / 'finished') now come back once a day, one hour before the
-- branch opens, instead of when a shift closes (0062): closing one shift and
-- opening the next mid-service put finished dishes back on sale.
--
-- 1. Drops the 0062 shift trigger and its function. expenses.payment_method stays.
-- 2. branch_settings (one row per branch) gains opens_at, closes_at (stored for
--    the record and a later settings UI; not used here) and availability_reset_on,
--    the business day of the last reset. Business day = local date of
--    (now - opens_at + 1h), so the reset hour can wrap to the previous evening
--    (opens 00:30 -> resets from 23:30 the day before).
-- 3. reset_station_availability(): hourly pg_cron job ('0 * * * *', UTC; Malaysia
--    is a whole +8 hours, so a 10:00 opening resets at the 09:00 KL run).
--    Time zone is Asia/Kuala_Lumpur, as in 0033 get_sales_summary (no per-branch tz).
--    A branch with no branch_settings row is given one with the defaults (all
--    defaults match the app's no-row fallback), so it resets at 09:00 too.
-- 4. On apply every branch is marked as already reset for the current business
--    day, so today's kitchen marks survive; the first reset is the next 09:00 KL.
-- ============================================================

DROP TRIGGER IF EXISTS shifts_close_resets_availability ON public.shifts;
DROP FUNCTION IF EXISTS public._shift_close_resets_availability();

ALTER TABLE public.branch_settings
  ADD COLUMN IF NOT EXISTS opens_at  TIME NOT NULL DEFAULT '10:00',
  ADD COLUMN IF NOT EXISTS closes_at TIME NOT NULL DEFAULT '00:00',
  ADD COLUMN IF NOT EXISTS availability_reset_on DATE;

-- p_now is for tests; the cron job calls it with no argument.
CREATE OR REPLACE FUNCTION public.reset_station_availability(p_now TIMESTAMPTZ DEFAULT now()) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO branch_settings(branch_id) SELECT id FROM branches ON CONFLICT (branch_id) DO NOTHING;
  -- A new row (new branch, or the app's first Settings save) starts its first day as done: no mid-day reset.
  UPDATE branch_settings
     SET availability_reset_on = ((p_now AT TIME ZONE 'Asia/Kuala_Lumpur') - opens_at::interval + interval '1 hour')::date
   WHERE availability_reset_on IS NULL;
  WITH due AS (
    UPDATE branch_settings s SET availability_reset_on = d.day
      FROM (SELECT branch_id,
                   ((p_now AT TIME ZONE 'Asia/Kuala_Lumpur') - opens_at::interval + interval '1 hour')::date AS day
              FROM branch_settings) d
     WHERE s.branch_id = d.branch_id
       AND s.availability_reset_on < d.day
    RETURNING s.branch_id)
  UPDATE products SET kitchen_status = 'available', availability_status = 'available'
   WHERE branch_id IN (SELECT branch_id FROM due)
     AND (kitchen_status IN ('out-of-stock', 'finished') OR availability_status IN ('out-of-stock', 'finished'));
$$;
REVOKE ALL ON FUNCTION public.reset_station_availability(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;

-- Apply: today's business day counts as done (see 4 above).
INSERT INTO public.branch_settings(branch_id) SELECT id FROM public.branches ON CONFLICT (branch_id) DO NOTHING;
UPDATE public.branch_settings
   SET availability_reset_on = ((now() AT TIME ZONE 'Asia/Kuala_Lumpur') - opens_at::interval + interval '1 hour')::date;

DO $$ BEGIN
  IF to_regnamespace('cron') IS NOT NULL THEN
    PERFORM cron.unschedule(jobname) FROM cron.job WHERE jobname = 'pos-availability-reset';
    PERFORM cron.schedule('pos-availability-reset', '0 * * * *', 'SELECT public.reset_station_availability()');
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

-- ROLLBACK (manual):
--   SELECT cron.unschedule('pos-availability-reset');
--   DROP FUNCTION IF EXISTS public.reset_station_availability(TIMESTAMPTZ);
--   ALTER TABLE public.branch_settings DROP COLUMN IF EXISTS opens_at,
--     DROP COLUMN IF EXISTS closes_at, DROP COLUMN IF EXISTS availability_reset_on;
--   re-run section 2 of 0062 to restore the shift-close reset.
