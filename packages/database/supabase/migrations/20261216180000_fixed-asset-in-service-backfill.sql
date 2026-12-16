-- An asset with no depreciation start date used to depreciate from its
-- acquisition date. A null start date now means "not yet placed in service",
-- so every asset already depreciating keeps its schedule by taking that date.
-- Under Construction and Draft assets stay null.
UPDATE "fixedAsset"
SET "depreciationStartDate" = "acquisitionDate"
WHERE "depreciationStartDate" IS NULL
  AND "acquisitionDate" IS NOT NULL
  AND "status" IN ('Active', 'Fully Depreciated');
