-- A price break belongs to its supplier part: deleting the supplier part, or the
-- supplier or item it is deleted with, deletes it. It used to refuse the delete.
ALTER TABLE "supplierPartPrice"
  DROP CONSTRAINT IF EXISTS "supplierPartPrice_supplierPartId_companyId_fkey";
ALTER TABLE "supplierPartPrice"
  ADD CONSTRAINT "supplierPartPrice_supplierPartId_companyId_fkey"
    FOREIGN KEY ("supplierPartId", "companyId") REFERENCES "supplierPart"("id", "companyId")
    ON DELETE CASCADE ON UPDATE CASCADE;
