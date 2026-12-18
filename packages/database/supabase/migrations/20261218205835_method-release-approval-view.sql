-- A method release request (documentType 'methodRelease') names the Draft
-- version it releases: the approvals list shows its item and version, and the
-- release note. Forked from 20261217160005_method-change-requests.sql.

CREATE OR REPLACE VIEW "approvalRequests" WITH (SECURITY_INVOKER=true) AS
SELECT
  ar."id",
  ar."documentType",
  ar."documentId",
  ar."status",
  ar."requestedBy",
  ar."requestedAt",
  ar."decisionBy",
  ar."decisionAt",
  ar."decisionNotes",
  ar."companyId",
  ar."createdAt",
  CASE
    WHEN ar."documentType" = 'purchaseOrder' THEN po."purchaseOrderId"
    WHEN ar."documentType" = 'qualityDocument' THEN qd."name"
    WHEN ar."documentType" = 'supplier' THEN sup."name"
    WHEN ar."documentType" = 'changeOrder' THEN co."changeOrderId"
    WHEN ar."documentType" = 'projectChangeRequest' THEN pcr."readableId"
    WHEN ar."documentType" = 'purchaseOrderForceDelete' THEN pofd."purchaseOrderReadableId"
    WHEN ar."documentType" = 'documentForceDelete' THEN fdr."documentReadableId"
    WHEN ar."documentType" = 'methodChangeRequest' THEN mcr."readableId"
    WHEN ar."documentType" = 'methodRelease' THEN
      concat_ws(' ', mri."readableIdWithRevision",
        CASE WHEN mm."versionLabel" IS NOT NULL THEN 'v' || mm."versionLabel"
          ELSE 'version ' || trim_scale(mm."version")::text END)
    ELSE NULL
  END AS "documentReadableId",
  CASE
    WHEN ar."documentType" = 'purchaseOrder' THEN s."name"
    WHEN ar."documentType" = 'qualityDocument' THEN qd."description"
    WHEN ar."documentType" = 'supplier' THEN NULL
    WHEN ar."documentType" = 'changeOrder' THEN co."name"
    WHEN ar."documentType" = 'projectChangeRequest' THEN pcr."title"
    WHEN ar."documentType" = 'purchaseOrderForceDelete' THEN pofd."reason"
    WHEN ar."documentType" = 'documentForceDelete' THEN fdr."reason"
    WHEN ar."documentType" = 'methodChangeRequest' THEN mcr."message"
    WHEN ar."documentType" = 'methodRelease' THEN mm."releaseNote"
    ELSE NULL
  END AS "documentDescription"
FROM "approvalRequest" ar
LEFT JOIN "purchaseOrder" po ON ar."documentType" = 'purchaseOrder' AND ar."documentId" = po."id"
LEFT JOIN "supplier" s ON po."supplierId" = s."id"
LEFT JOIN "qualityDocument" qd ON ar."documentType" = 'qualityDocument' AND ar."documentId" = qd."id"
LEFT JOIN "supplier" sup ON ar."documentType" = 'supplier' AND ar."documentId" = sup."id"
LEFT JOIN "changeOrder" co ON ar."documentType" = 'changeOrder' AND ar."documentId" = co."id" AND ar."companyId" = co."companyId"
LEFT JOIN "projectChangeRequest" pcr ON ar."documentType" = 'projectChangeRequest' AND ar."documentId" = pcr."id" AND ar."companyId" = pcr."companyId"
LEFT JOIN "purchaseOrderForceDeleteRequest" pofd ON ar."documentType" = 'purchaseOrderForceDelete' AND ar."documentId" = pofd."id" AND ar."companyId" = pofd."companyId"
LEFT JOIN "forceDeleteRequest" fdr ON ar."documentType" = 'documentForceDelete' AND ar."documentId" = fdr."id" AND ar."companyId" = fdr."companyId"
LEFT JOIN "methodChangeRequest" mcr ON ar."documentType" = 'methodChangeRequest' AND ar."documentId" = mcr."id" AND ar."companyId" = mcr."companyId"
LEFT JOIN "makeMethod" mm ON ar."documentType" = 'methodRelease' AND ar."documentId" = mm."id" AND ar."companyId" = mm."companyId"
LEFT JOIN "item" mri ON mri."id" = mm."itemId" AND mri."companyId" = mm."companyId";
