-- The contact and location reads (20261221190004, 20261221190013) trust the
-- row's own "companyId" instead of reading its customer's or supplier's. That
-- holds only while each composite tenant FK is validated: a row whose
-- "companyId" is not its parent's would be read by the wrong company.
-- 20260703143904_composite-tenant-fks left a FK NOT VALID, with a WARNING,
-- where existing rows broke it. Validate any such FK here, and stop the
-- migration while rows still break one, naming the rows to clean up.
SET lock_timeout = '5s';

DO $$
DECLARE
  fk record;
BEGIN
  FOR fk IN
    SELECT * FROM (VALUES
      ('customerContact', 'customerContact_customerId_fkey', 'customerId', 'customer'),
      ('customerLocation', 'customerLocation_customerId_fkey', 'customerId', 'customer'),
      ('supplierContact', 'supplierContact_supplierId_fkey', 'supplierId', 'supplier'),
      ('supplierLocation', 'supplierLocation_supplierId_fkey', 'supplierId', 'supplier')
    ) AS t(child, conname, col, parent)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = format('public.%I', fk.child)::regclass
        AND conname = fk.conname
    ) THEN
      RAISE EXCEPTION 'contact-location-tenant-fks: %.% is missing; the company-scoped reads need it', fk.child, fk.conname;
    END IF;
    BEGIN
      EXECUTE format('ALTER TABLE public.%I VALIDATE CONSTRAINT %I', fk.child, fk.conname);
    EXCEPTION WHEN foreign_key_violation THEN
      RAISE EXCEPTION '%', format(
        'contact-location-tenant-fks: %s has rows whose "companyId" is not their %s''s; the company-scoped reads would show them to the wrong company. Find them with: SELECT c.* FROM public.%I c JOIN public.%I p ON p.id = c.%I WHERE p."companyId" <> c."companyId"; then fix or delete them and run this migration again.',
        fk.child, fk.parent, fk.child, fk.parent, fk.col);
    END;
  END LOOP;
END
$$;

RESET lock_timeout;
