-- ============================================================
-- 0077_receipt_format.sql
--
-- The customer receipt's format (labels, optional lines, what to show), edited in Business
-- Settings and shared by every device at the branch. Was saved per device by the old Bill
-- Format page. An empty object = the default receipt (src/lib/billFormat.ts).
--
-- Additive only. Idempotent.
-- ============================================================

alter table public.branch_settings add column if not exists receipt_format jsonb not null default '{}'::jsonb;
