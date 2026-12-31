-- Dangerous goods classification of an item, and the copy a posted shipment keeps.
--
-- An item has three states: no row (not assessed), "regulated" FALSE (assessed,
-- not dangerous goods in transport) and "regulated" TRUE (dangerous goods, with
-- the elements of the basic description: 49 CFR 172.202, UN Model Regulations
-- 5.4.1.4). The class and packing group lists are plain text with a CHECK, not
-- enums: "1.4" is data. The same lists are in @carbon/utils (dangerous-goods.ts);
-- change both together. Cross-field rules (a packing group on a gas, a
-- compatibility group outside Class 1) are checked by the one operation that
-- writes the row, not here.
--
-- Policies and event triggers are not written here: authz/manifest.ts and
-- event-system/attachments.ts declare them.

CREATE TABLE IF NOT EXISTS "itemDangerousGoods" (
    "id" TEXT NOT NULL DEFAULT id('idg'),
    "companyId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "regulated" BOOLEAN NOT NULL,
    "unNumber" TEXT,
    "properShippingName" TEXT,
    "technicalName" TEXT,
    "hazardClass" TEXT,
    "compatibilityGroup" TEXT,
    "subsidiaryHazards" TEXT[] NOT NULL DEFAULT '{}',
    "packingGroup" TEXT,
    "limitedQuantity" BOOLEAN NOT NULL DEFAULT FALSE,
    "marinePollutant" BOOLEAN NOT NULL DEFAULT FALSE,
    "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
    "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
    "updatedAt" TIMESTAMP WITH TIME ZONE,

    CONSTRAINT "itemDangerousGoods_pkey" PRIMARY KEY ("id", "companyId"),
    CONSTRAINT "itemDangerousGoods_companyId_fkey" FOREIGN KEY ("companyId")
        REFERENCES "company"("id") ON DELETE CASCADE,
    CONSTRAINT "itemDangerousGoods_itemId_fkey" FOREIGN KEY ("itemId")
        REFERENCES "item"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    -- One classification per item. Also the index every read by item uses.
    CONSTRAINT "itemDangerousGoods_itemId_companyId_key" UNIQUE ("itemId", "companyId"),
    CONSTRAINT "itemDangerousGoods_unNumber_check"
        CHECK ("unNumber" ~ '^(UN|NA|ID)[0-9]{4}$'),
    CONSTRAINT "itemDangerousGoods_properShippingName_check"
        CHECK (btrim("properShippingName") <> ''),
    CONSTRAINT "itemDangerousGoods_hazardClass_check"
        CHECK ("hazardClass" IN (
            '1.1', '1.2', '1.3', '1.4', '1.5', '1.6', '2.1', '2.2', '2.3', '3',
            '4.1', '4.2', '4.3', '5.1', '5.2', '6.1', '6.2', '7', '8', '9')),
    CONSTRAINT "itemDangerousGoods_compatibilityGroup_check"
        CHECK ("compatibilityGroup" IN (
            'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'J', 'K', 'L', 'N', 'S')),
    CONSTRAINT "itemDangerousGoods_subsidiaryHazards_check"
        CHECK (
            cardinality("subsidiaryHazards") <= 3
            AND "subsidiaryHazards" <@ ARRAY[
                '1.1', '1.2', '1.3', '1.4', '1.5', '1.6', '2.1', '2.2', '2.3', '3',
                '4.1', '4.2', '4.3', '5.1', '5.2', '6.1', '6.2', '7', '8', '9']
        ),
    CONSTRAINT "itemDangerousGoods_packingGroup_check"
        CHECK ("packingGroup" IN ('I', 'II', 'III')),
    -- Dangerous goods need the three required elements; "not dangerous goods"
    -- holds no detail, so a stale UN number can never print.
    CONSTRAINT "itemDangerousGoods_regulated_check" CHECK (
        (
            "regulated"
            AND "unNumber" IS NOT NULL
            AND "properShippingName" IS NOT NULL
            AND "hazardClass" IS NOT NULL
        )
        OR (
            NOT "regulated"
            AND "unNumber" IS NULL
            AND "properShippingName" IS NULL
            AND "technicalName" IS NULL
            AND "hazardClass" IS NULL
            AND "compatibilityGroup" IS NULL
            AND "packingGroup" IS NULL
            AND "subsidiaryHazards" = '{}'
            AND NOT "limitedQuantity"
            AND NOT "marinePollutant"
        )
    )
);

CREATE INDEX IF NOT EXISTS "itemDangerousGoods_companyId_idx" ON "itemDangerousGoods" ("companyId");
CREATE INDEX IF NOT EXISTS "itemDangerousGoods_createdBy_idx" ON "itemDangerousGoods" ("createdBy");
CREATE INDEX IF NOT EXISTS "itemDangerousGoods_updatedBy_idx" ON "itemDangerousGoods" ("updatedBy");

-- What a line shipped as. Written once, when its shipment becomes Posted, by the
-- snapshot_shipment_dangerous_goods / snapshot_shipment_line_dangerous_goods
-- statement handlers, so every posting path is covered. One row per dangerous
-- goods line; a line of anything else has none. Later changes to the item do
-- not reach it, and a reprint shows what shipped.
CREATE TABLE IF NOT EXISTS "shipmentLineDangerousGoods" (
    "id" TEXT NOT NULL DEFAULT id('sdg'),
    "companyId" TEXT NOT NULL,
    "shipmentLineId" TEXT NOT NULL,
    "unNumber" TEXT NOT NULL,
    "properShippingName" TEXT NOT NULL,
    "technicalName" TEXT,
    "hazardClass" TEXT NOT NULL,
    "compatibilityGroup" TEXT,
    "subsidiaryHazards" TEXT[] NOT NULL DEFAULT '{}',
    "packingGroup" TEXT,
    "limitedQuantity" BOOLEAN NOT NULL DEFAULT FALSE,
    "marinePollutant" BOOLEAN NOT NULL DEFAULT FALSE,
    "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
    "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
    "updatedAt" TIMESTAMP WITH TIME ZONE,

    CONSTRAINT "shipmentLineDangerousGoods_pkey" PRIMARY KEY ("id", "companyId"),
    CONSTRAINT "shipmentLineDangerousGoods_companyId_fkey" FOREIGN KEY ("companyId")
        REFERENCES "company"("id") ON DELETE CASCADE,
    CONSTRAINT "shipmentLineDangerousGoods_shipmentLineId_fkey" FOREIGN KEY ("shipmentLineId")
        REFERENCES "shipmentLine"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "shipmentLineDangerousGoods_shipmentLineId_companyId_key"
        UNIQUE ("shipmentLineId", "companyId")
);

CREATE INDEX IF NOT EXISTS "shipmentLineDangerousGoods_companyId_idx" ON "shipmentLineDangerousGoods" ("companyId");
CREATE INDEX IF NOT EXISTS "shipmentLineDangerousGoods_createdBy_idx" ON "shipmentLineDangerousGoods" ("createdBy");
CREATE INDEX IF NOT EXISTS "shipmentLineDangerousGoods_updatedBy_idx" ON "shipmentLineDangerousGoods" ("updatedBy");

-- The monitored number a shipping document must carry (49 CFR 172.604). It is
-- the shipper's, not the item's. NULL prints nothing.
ALTER TABLE "companySettings"
  ADD COLUMN IF NOT EXISTS "dangerousGoodsEmergencyPhone" TEXT;
