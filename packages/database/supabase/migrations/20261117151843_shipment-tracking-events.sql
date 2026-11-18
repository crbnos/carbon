-- Carrier tracking events (spec .ai/specs/2026-11-17-carrier-transit-ship-by-dates.md,
-- section 9). A tracking provider's webhook (Shippo) stores one row per
-- shipment and carrier status update; the shipment's delivery timeline reads
-- them. Only the webhook (service role) writes: the RLS rule refuses API writes.

DO $$ BEGIN
  CREATE TYPE "shipmentTrackingStatus" AS ENUM (
    -- The carrier has the parcel's details but has not scanned it yet.
    'Unknown',
    'Label Created',
    'In Transit',
    'Out for Delivery',
    'Delivered',
    'Exception',
    'Returned'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "shipmentTrackingEvent" (
  "id" TEXT NOT NULL DEFAULT id('ste'),
  "companyId" TEXT NOT NULL,
  "shipmentId" TEXT NOT NULL,
  "trackingNumber" TEXT NOT NULL,
  "status" "shipmentTrackingStatus" NOT NULL,
  "occurredAt" TIMESTAMP WITH TIME ZONE NOT NULL,
  "location" TEXT,
  "message" TEXT,
  -- The provider's status, as it sent it: 'TRANSIT'.
  "carrierStatus" TEXT,
  -- The provider's substatus code, as it sent it: 'delivery_attempted'.
  "carrierSubstatus" TEXT,
  -- The provider's substatus text: 'Address is incorrect.'
  "detail" TEXT,
  -- The provider says someone must act (a bad address, held at customs).
  "actionRequired" BOOLEAN NOT NULL DEFAULT FALSE,
  "carrier" TEXT,
  -- The tracking provider that delivered it, by name: 'Shippo'.
  "source" TEXT NOT NULL,
  "externalEventId" TEXT,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id"),
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id"),
  "updatedAt" TIMESTAMP WITH TIME ZONE,

  CONSTRAINT "shipmentTrackingEvent_pkey" PRIMARY KEY ("id", "companyId"),
  -- A provider can deliver the same event twice (Shippo's are not idempotent).
  CONSTRAINT "shipmentTrackingEvent_unique"
    UNIQUE ("shipmentId", "status", "occurredAt", "companyId"),
  CONSTRAINT "shipmentTrackingEvent_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "shipmentTrackingEvent_shipmentId_fkey"
    FOREIGN KEY ("shipmentId") REFERENCES "shipment"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "shipmentTrackingEvent_companyId_idx"
  ON "shipmentTrackingEvent" ("companyId");
CREATE INDEX IF NOT EXISTS "shipmentTrackingEvent_shipmentId_idx"
  ON "shipmentTrackingEvent" ("shipmentId", "occurredAt");
CREATE INDEX IF NOT EXISTS "shipmentTrackingEvent_trackingNumber_idx"
  ON "shipmentTrackingEvent" ("companyId", "trackingNumber");
CREATE INDEX IF NOT EXISTS "shipmentTrackingEvent_createdBy_idx"
  ON "shipmentTrackingEvent" ("createdBy");

-- The carrier's own estimated delivery date, in the company's time zone, from
-- the latest tracking update. Shown next to Carbon's estimate, never in place
-- of it: the transit statistics measure Carbon's transit days.
ALTER TABLE "shipment" ADD COLUMN IF NOT EXISTS "carrierEta" DATE;
-- The carrier's first estimate for the parcel (Shippo's original_eta), so the
-- timeline can show how far the ETA moved.
ALTER TABLE "shipment" ADD COLUMN IF NOT EXISTS "carrierOriginalEta" DATE;

-- The webhook finds a company's posted shipments by tracking number.
CREATE INDEX IF NOT EXISTS "shipment_companyId_trackingNumber_idx"
  ON "shipment" ("companyId", "trackingNumber")
  WHERE "trackingNumber" IS NOT NULL;

ALTER TABLE "shipmentTrackingEvent" ENABLE ROW LEVEL SECURITY;
-- Policies come from packages/database/src/authz/manifest.ts.
