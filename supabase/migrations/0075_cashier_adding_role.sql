-- 0075: "cashier_adding" (Cashier Adding), a permission given ON TOP of a main role: a
-- cashier with it adds items to a table's bill without switching to waiter. Allowed only
-- in extra_roles (0044); users_role_check is left alone so it can never be a main role.
-- Widening the lists keeps every existing row and older app versions valid.

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_extra_roles_valid;
ALTER TABLE public.users ADD CONSTRAINT users_extra_roles_valid CHECK (extra_roles <@ ARRAY[
  'cashier','waiter','swaiter','kitchen','hr','juice','shawarma','staff','accounting','manager','supervisor','cancellation','cashier_adding']::text[]);
ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_extra_roles_valid;
ALTER TABLE public.employees ADD CONSTRAINT employees_extra_roles_valid CHECK (extra_roles <@ ARRAY[
  'cashier','waiter','swaiter','kitchen','hr','juice','shawarma','staff','accounting','manager','supervisor','cancellation','cashier_adding']::text[]);
