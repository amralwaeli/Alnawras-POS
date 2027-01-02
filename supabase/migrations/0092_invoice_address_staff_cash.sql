-- 0092: the address on invoices and quotations, and cash that staff put in the drawer.
--   branch_settings.invoice_address   "From" lines on invoices and quotations. Empty: invoice_from, as before.
--                                     invoice_from stays the address on receipts.
--   staff_cash                        'in'   a staff member put their own money in the drawer
--                                     'back' the restaurant gave it back from the drawer
--                                     Neither a sale, an expense nor an advance. The app adds and reads rows, and
--                                     never changes or deletes one. The server sets created_at, which decides the shift.
--   _staff_cash_check                 refuses giving back more than that person is owed in that branch. Two tills
--                                     doing it at the same moment wait for each other, per branch and person.
-- Apply BEFORE deploying the matching client. Older clients keep working. REQUIRES: 0032, 0082. Idempotent.

ALTER TABLE public.branch_settings ADD COLUMN IF NOT EXISTS invoice_address TEXT;
ALTER TABLE public.branch_settings DROP CONSTRAINT IF EXISTS branch_settings_invoice_address_len;
ALTER TABLE public.branch_settings ADD CONSTRAINT branch_settings_invoice_address_len
  CHECK (invoice_address IS NULL OR length(invoice_address) <= 1000);

CREATE TABLE IF NOT EXISTS public.staff_cash (
  id              TEXT PRIMARY KEY,          -- made by the app, so a retry cannot save it twice
  branch_id       TEXT NOT NULL,
  employee_id     TEXT NOT NULL,             -- users.id, no foreign key: a removed account must still be payable
  employee_name   TEXT NOT NULL CHECK (length(btrim(employee_name)) BETWEEN 1 AND 120),
  kind            TEXT NOT NULL CHECK (kind IN ('in', 'back')),
  amount          NUMERIC(10,2) NOT NULL CHECK (amount > 0 AND amount <= 1000000),
  note            TEXT CHECK (note IS NULL OR length(note) <= 300),
  created_by      TEXT,
  created_by_name TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_cash_branch_created_idx ON public.staff_cash(branch_id, created_at);

ALTER TABLE public.staff_cash ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS branch_read ON public.staff_cash;
CREATE POLICY branch_read ON public.staff_cash FOR SELECT TO authenticated
  USING (branch_id = (SELECT public.current_device_branch()));
DROP POLICY IF EXISTS branch_append ON public.staff_cash;
CREATE POLICY branch_append ON public.staff_cash FOR INSERT TO authenticated
  WITH CHECK (branch_id = (SELECT public.current_device_branch())
    AND (kind = 'back' OR EXISTS (SELECT 1 FROM public.users u
           WHERE u.id = employee_id AND u.branch_id = (SELECT public.current_device_branch()))));
REVOKE ALL ON public.staff_cash FROM anon, authenticated;
GRANT SELECT, INSERT ON public.staff_cash TO authenticated;

CREATE OR REPLACE FUNCTION public._staff_cash_check() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE v_owed NUMERIC;
BEGIN
  NEW.created_at := now();
  IF NEW.kind = 'back' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('staff_cash:' || NEW.branch_id || ':' || NEW.employee_id, 0));
    -- A retry of a saved row goes on to the primary key's "duplicate", not to "nothing is owed".
    IF NOT EXISTS (SELECT 1 FROM staff_cash WHERE id = NEW.id) THEN
      SELECT COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) INTO v_owed
        FROM staff_cash WHERE branch_id = NEW.branch_id AND employee_id = NEW.employee_id;
      IF NEW.amount > v_owed THEN
        RAISE EXCEPTION 'Only % is still owed to %.', to_char(v_owed, 'FM999999990.00'), NEW.employee_name;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public._staff_cash_check() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS staff_cash_check ON public.staff_cash;
CREATE TRIGGER staff_cash_check BEFORE INSERT ON public.staff_cash
  FOR EACH ROW EXECUTE FUNCTION public._staff_cash_check();

NOTIFY pgrst, 'reload schema';

-- ROLLBACK (manual; the old client first. Loses who is owed what):
--   DROP TABLE IF EXISTS public.staff_cash;
--   DROP FUNCTION IF EXISTS public._staff_cash_check();
--   ALTER TABLE public.branch_settings DROP COLUMN IF EXISTS invoice_address;
