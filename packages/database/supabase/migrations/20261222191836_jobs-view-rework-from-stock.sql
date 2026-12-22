-- The jobs list shows and filters rework jobs: the view gains the job's
-- reworkFromStock flag, as its last column so CREATE OR REPLACE keeps the rest.
CREATE OR REPLACE VIEW "jobs" WITH (SECURITY_INVOKER = true) AS
 WITH job_model AS (
         SELECT j_1.id AS job_id,
            j_1."companyId",
            COALESCE(j_1."modelUploadId", i_1."modelUploadId") AS model_upload_id
           FROM job j_1
             JOIN item i_1 ON j_1."itemId" = i_1.id AND j_1."companyId" = i_1."companyId"
        )
 SELECT j.id,
    j."jobId",
    j."itemId",
    j."unitOfMeasureCode",
    j."customerId",
    j."locationId",
    j.status,
    j."dueDate",
    j."deadlineType",
    j.quantity,
    j."scrapQuantity",
    j."quantityComplete",
    j."quantityShipped",
    j."quantityReceivedToInventory",
    j."salesOrderId",
    j."salesOrderLineId",
    j."quoteId",
    j."quoteLineId",
    j."modelUploadId",
    j.notes,
    j.assignee,
    j."customFields",
    j."companyId",
    j."createdAt",
    j."createdBy",
    j."updatedAt",
    j."updatedBy",
    j.tags,
    j.configuration,
    j."releasedDate",
    j."completedDate",
    j."estimatedTime",
    j."actualTime",
    j."secondsToComplete",
    j."startDate",
    j."storageUnitId",
    j.priority,
    j."projectedCompletionAt",
    j."scheduleOutdatedReason",
    j."scheduleOutdatedAt",
    j."productionQuantity",
    j."fixedAssetClassId",
    j."fixedAssetId",
    jmm.id AS "jobMakeMethodId",
    i.name,
    i."readableIdWithRevision" AS "itemReadableIdWithRevision",
    i.type AS "itemType",
    i.name AS description,
    i."itemTrackingType",
    i.active,
    i."replenishmentSystem",
    mu.id AS "modelId",
    mu."autodeskUrn",
    mu."modelPath",
        CASE
            WHEN i."thumbnailPath" IS NULL AND mu."thumbnailPath" IS NOT NULL THEN mu."thumbnailPath"
            ELSE i."thumbnailPath"
        END AS "thumbnailPath",
    mu.name AS "modelName",
    mu.size AS "modelSize",
    so."salesOrderId" AS "salesOrderReadableId",
    qo."quoteId" AS "quoteReadableId",
    j."reworkFromStock"
   FROM job j
     LEFT JOIN "jobMakeMethod" jmm ON jmm."jobId" = j.id AND jmm."parentMaterialId" IS NULL
     JOIN item i ON j."itemId" = i.id AND j."companyId" = i."companyId"
     LEFT JOIN job_model jm ON j.id = jm.job_id AND j."companyId" = jm."companyId"
     LEFT JOIN "modelUpload" mu ON mu.id = jm.model_upload_id
     LEFT JOIN "salesOrder" so ON j."salesOrderId" = so.id AND j."companyId" = so."companyId"
     LEFT JOIN quote qo ON j."quoteId" = qo.id AND j."companyId" = qo."companyId";
