-- Carrier transit estimates (spec .ai/specs/2026-11-17-carrier-transit-ship-by-dates.md,
-- section 10). A shipping method links to a carrier service level, and a
-- background job stores the carrier's transit days for each ship-from location
-- and destination postal code. Only that job (service role) writes the table:
-- the RLS rule refuses API writes.

-- The carrier's service level for the method, as the provider names it:
-- Shippo's token, for example 'ups_ground'.
ALTER TABLE "shippingMethod" ADD COLUMN IF NOT EXISTS "carrierServiceCode" TEXT;

CREATE TABLE IF NOT EXISTS "shippingTransitEstimate" (
  "id" TEXT NOT NULL DEFAULT id('tre'),
  "companyId" TEXT NOT NULL,
  "shippingMethodId" TEXT NOT NULL,
  -- The ship-from location.
  "locationId" TEXT NOT NULL,
  "destinationCountryCode" TEXT NOT NULL,
  -- Normalized by normalizePostalCode (@carbon/utils): a US code keeps its
  -- first 5 digits; any other code is upper case without spaces.
  "destinationPostalCode" TEXT NOT NULL,
  -- Business days, as the carrier quotes them.
  "transitDays" INTEGER NOT NULL CHECK ("transitDays" >= 0),
  -- The carrier's own wording: 'Delivery in 1 to 5 business days'.
  "durationTerms" TEXT,
  -- The provider that quoted it: 'Shippo'.
  "source" TEXT NOT NULL,
  "quotedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id"),
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id"),
  "updatedAt" TIMESTAMP WITH TIME ZONE,

  CONSTRAINT "shippingTransitEstimate_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "shippingTransitEstimate_lane_key"
    UNIQUE ("companyId", "shippingMethodId", "locationId", "destinationCountryCode", "destinationPostalCode"),
  CONSTRAINT "shippingTransitEstimate_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "shippingTransitEstimate_shippingMethodId_fkey"
    FOREIGN KEY ("shippingMethodId") REFERENCES "shippingMethod"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "shippingTransitEstimate_locationId_fkey"
    FOREIGN KEY ("locationId") REFERENCES "location"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "shippingTransitEstimate_companyId_idx"
  ON "shippingTransitEstimate" ("companyId");
CREATE INDEX IF NOT EXISTS "shippingTransitEstimate_shippingMethodId_idx"
  ON "shippingTransitEstimate" ("shippingMethodId");
CREATE INDEX IF NOT EXISTS "shippingTransitEstimate_locationId_idx"
  ON "shippingTransitEstimate" ("locationId");
CREATE INDEX IF NOT EXISTS "shippingTransitEstimate_createdBy_idx"
  ON "shippingTransitEstimate" ("createdBy");

ALTER TABLE "shippingTransitEstimate" ENABLE ROW LEVEL SECURITY;
-- Policies come from packages/database/src/authz/manifest.ts.
