-- A storage type's id alone does not prove that the item may use it.
-- Replace the old reference atomically, including on a migration retry.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public."storageType"'::regclass
      AND conname = 'storageType_id_companyId_key'
  ) THEN
    ALTER TABLE public."storageType"
      ADD CONSTRAINT "storageType_id_companyId_key" UNIQUE ("id", "companyId");
  END IF;

  -- A type cannot move its assignments to another company. Deleting it
  -- still clears only the assignments and leaves the items in place.
  ALTER TABLE public."itemStorage"
    DROP CONSTRAINT IF EXISTS "itemStorage_storageTypeId_fkey";
  ALTER TABLE public."itemStorage"
    ADD CONSTRAINT "itemStorage_storageTypeId_fkey"
      FOREIGN KEY ("storageTypeId", "companyId")
      REFERENCES public."storageType" ("id", "companyId")
      ON DELETE CASCADE ON UPDATE RESTRICT;
END
$$;

CREATE INDEX IF NOT EXISTS "itemStorage_storageTypeId_companyId_idx"
  ON public."itemStorage" ("storageTypeId", "companyId");
DROP INDEX IF EXISTS public."itemStorage_storageTypeId_idx";
