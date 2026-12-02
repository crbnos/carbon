-- Release picking lists leave out made parts (replenishment Make): in a line
-- flow a sub-assembly comes from its own line. When a company keeps finished
-- sub-assemblies on the shelf and kits them into a tote, they must be picked
-- like any other part. This switch turns that on.
ALTER TABLE "companySettings"
  ADD COLUMN IF NOT EXISTS "pickMadePartsOnRelease" BOOLEAN NOT NULL DEFAULT false;
