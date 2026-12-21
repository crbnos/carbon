-- The inputs of a unit, newest consume first. A part consumed on one job
-- material, given back and consumed on another has two rows; netTrackedInputs
-- (packages/lib/src/production/required-scans.ts) keeps the first, which must be
-- the consume that holds it now.

CREATE OR REPLACE FUNCTION get_direct_descendants_of_tracked_entity_strict(p_tracked_entity_id TEXT)
RETURNS TABLE (
    "trackedActivityId" TEXT,
    "id" TEXT,
    "readableId" TEXT,
    "quantity" NUMERIC,
    "status" "trackedEntityStatus",
    "sourceDocument" TEXT,
    "sourceDocumentId" TEXT,
    "sourceDocumentReadableId" TEXT,
    "activityAttributes" JSONB,
    "attributes" JSONB
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        ta."id" AS "trackedActivityId",
        te."id",
        te."readableId",
        te."quantity",
        te."status",
        te."sourceDocument",
        te."sourceDocumentId",
        te."sourceDocumentReadableId",
        ta."attributes" AS "activityAttributes",
        te."attributes" AS "attributes"
    FROM "trackedActivityInput" tai
    INNER JOIN "trackedEntity" te
        ON tai."trackedEntityId" = te."id"
    INNER JOIN "trackedActivity" ta
        ON tai."trackedActivityId" = ta."id"
    WHERE tai."trackedActivityId" IN (
        SELECT tao."trackedActivityId"
        FROM "trackedActivityOutput" tao
        LEFT JOIN "trackedActivityInput" tai2
            ON tao."trackedActivityId" = tai2."trackedActivityId"
            AND tai2."trackedEntityId" = p_tracked_entity_id
        WHERE tao."trackedEntityId" = p_tracked_entity_id
            AND tai2."trackedEntityId" IS NULL
    )
    ORDER BY ta."createdAt" DESC;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION get_direct_descendants_of_tracked_entities_strict(
    p_tracked_entity_ids TEXT[],
    p_company_id TEXT
)
RETURNS TABLE (
    "sourceEntityId" TEXT,
    "trackedActivityId" TEXT,
    "id" TEXT,
    "readableId" TEXT,
    "quantity" NUMERIC,
    "status" "trackedEntityStatus",
    "sourceDocument" TEXT,
    "sourceDocumentId" TEXT,
    "sourceDocumentReadableId" TEXT,
    "activityAttributes" JSONB,
    "attributes" JSONB
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        seed.id AS "sourceEntityId",
        ta."id" AS "trackedActivityId",
        te."id",
        te."readableId",
        te."quantity",
        te."status",
        te."sourceDocument",
        te."sourceDocumentId",
        te."sourceDocumentReadableId",
        ta."attributes" AS "activityAttributes",
        te."attributes" AS "attributes"
    FROM unnest(p_tracked_entity_ids) AS seed(id)
    JOIN "trackedActivityOutput" tao
        ON tao."trackedEntityId" = seed.id
        AND tao."companyId" = p_company_id
    JOIN "trackedActivityInput" tai
        ON tai."trackedActivityId" = tao."trackedActivityId"
        AND tai."companyId" = p_company_id
    LEFT JOIN "trackedActivityInput" tai2
        ON tai2."trackedActivityId" = tao."trackedActivityId"
        AND tai2."trackedEntityId" = seed.id
    JOIN "trackedEntity" te
        ON te."id" = tai."trackedEntityId"
        AND te."companyId" = p_company_id
    JOIN "trackedActivity" ta
        ON ta."id" = tai."trackedActivityId"
        AND ta."companyId" = p_company_id
    WHERE tai2."trackedEntityId" IS NULL
    ORDER BY ta."createdAt" DESC;
END;
$$ LANGUAGE plpgsql;
