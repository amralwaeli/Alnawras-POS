-- ============================================================
-- 0068_strip_hidden_choices.sql
--
-- A free default choice of a group set to "don't print the default" (0066:
-- print_default = false, e.g. "Normal ice") is not kept on the order line at all.
-- 0066 snapshots it with hideOnTicket = true and the new app hides it, but a
-- print station still running an older app printed it anyway. Dropping it when
-- the line is saved hides it on every ticket, screen and receipt, whatever app
-- version prints it. Only price 0 entries are dropped (the line price already
-- includes add-ons, but a paid choice should stay visible).
-- ============================================================

CREATE OR REPLACE FUNCTION public._strip_hidden_choices() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF jsonb_typeof(NEW.modifiers) = 'array' THEN
    NEW.modifiers := COALESCE((
      SELECT jsonb_agg(m ORDER BY i) FROM jsonb_array_elements(NEW.modifiers) WITH ORDINALITY AS e(m, i)
       WHERE NOT (COALESCE(m->'hideOnTicket' = 'true'::jsonb, false)
                  AND COALESCE(m->'price', '0'::jsonb) IN ('0'::jsonb, '0.00'::jsonb, '0.0'::jsonb)
                  -- keep a hidden choice that other choices hang off (its follow-ups need their parent)
                  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.modifiers) c
                                   WHERE c->>'parentOptionId' = m->>'optionId'))
    ), '[]'::jsonb);
  END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public._strip_hidden_choices() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS order_items_strip_hidden_choices ON public.order_items;
CREATE TRIGGER order_items_strip_hidden_choices
  BEFORE INSERT OR UPDATE OF modifiers ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public._strip_hidden_choices();

-- ROLLBACK (manual): DROP TRIGGER IF EXISTS order_items_strip_hidden_choices ON public.order_items;
--                    DROP FUNCTION IF EXISTS public._strip_hidden_choices();
