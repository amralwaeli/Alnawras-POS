-- ============================================================
-- 0069_option_ask_note.sql
--
-- modifier_options.ask_note: after this choice, ask for a short note (e.g. a set
-- meal's free drink → "less sweet"), with or without follow-up groups.
--
-- _add_order_items (0066) already snapshots option_notes for ANY chosen option, so it
-- is unchanged. Additive: old apps never read the column. Apply BEFORE deploying the client.
-- RLS: new column on a table whose policies are row-level and grants table-level (0032).
-- ============================================================

ALTER TABLE public.modifier_options ADD COLUMN IF NOT EXISTS ask_note BOOLEAN NOT NULL DEFAULT false;
