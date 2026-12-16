-- When a person or a run starts an invoice email, the invoice shows "Sending…"
-- until the mail server accepts or refuses it. The invoice email job clears
-- sendQueuedAt when the send ends, either way (sentAt or sendError).
-- sendVia is how the invoice was last sent (Post's Send Via, Send, or its
-- source's automation): "Sent via Stripe" reads it, and Send retries a failed
-- Stripe send through Stripe.
-- automateOn is the day the daily run posts (and sends) a draft a person made
-- ahead of its due date: a rental invoice drafted early waits for it.
SET lock_timeout = '5s';

ALTER TABLE "salesInvoice" ADD COLUMN IF NOT EXISTS "sendQueuedAt" TIMESTAMPTZ;
ALTER TABLE "salesInvoice" ADD COLUMN IF NOT EXISTS "sendVia" TEXT
  CHECK ("sendVia" IN ('Email', 'Stripe'));
ALTER TABLE "salesInvoice" ADD COLUMN IF NOT EXISTS "automateOn" DATE;

RESET lock_timeout;

-- Before "sendVia", a Stripe send was marked only by "sentTo" = 'Stripe'. The
-- send state reads "sendVia" alone. Marking how an invoice was sent changes
-- nothing an accounting provider, webhook or workflow cares about, so their
-- events are suppressed (a DO block, so the setting and the update share one
-- transaction).
DO $$
BEGIN
  PERFORM set_config('app.sync_in_progress', 'true', true);

  UPDATE "salesInvoice"
  SET "sendVia" = 'Stripe'
  WHERE "sentTo" = 'Stripe' AND "sendVia" IS NULL;

  PERFORM set_config('app.sync_in_progress', 'false', true);
END $$;

-- The Invoicing a scheduled invoice's rental agreement has now, picked as
-- findInvoicesToAutomate picks it. SECURITY DEFINER, so a reader of sales
-- invoices sees Scheduled without reading rental agreements; it answers only
-- for a company whose invoices the caller may read, as the API can call it.
CREATE OR REPLACE FUNCTION public.sales_invoice_agreement_automation(p_invoice_id text, p_company_id text)
RETURNS "invoiceAutomation"
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(ra."invoiceAutomation", cs."invoiceAutomation")
  FROM "salesInvoiceLine" l
  JOIN "rentalAgreement" ra ON ra."id" = l."rentalAgreementId"
    AND ra."companyId" = l."companyId"
  JOIN "companySettings" cs ON cs."id" = ra."companyId"
  WHERE l."invoiceId" = p_invoice_id
    AND l."companyId" = p_company_id
    -- service_role and direct connections (jobs, Kysely) are already trusted.
    AND (
      current_setting('role', true) NOT IN ('anon', 'authenticated')
      OR p_company_id = ANY (get_companies_with_module_view(ARRAY['invoicing']::text[], '{}'::text[]))
    )
  ORDER BY l."rentalAgreementId"
  LIMIT 1
$$;

-- Forked from 20261202123103_invoice-overdue-on-the-company-day.sql, the newest
-- definition of "salesInvoices". The changes: the last columns, "sendQueuedAt",
-- "sendVia", "automateOn" and "agreementInvoiceAutomation" (the Invoicing a
-- scheduled invoice's rental agreement has now: it reads Scheduled only while
-- that still posts), and "needsReview" also counts a send nothing finished
-- within 15 minutes (SALES_INVOICE_SEND_TIMEOUT_MINUTES in invoicing.utils.ts).
-- CREATE OR REPLACE, not DROP: columns added at the end keep the row type that
-- searchSalesInvoices (20261102105641_deep-list-search.sql) returns.
CREATE OR REPLACE VIEW "salesInvoices" WITH(SECURITY_INVOKER=true) AS
  WITH settled AS (
    SELECT s."targetSalesInvoiceId", s."companyId",
      SUM(COALESCE(s."sourceAmount", s."appliedAmount", 0) + round(
        (COALESCE(s."discountAmount", 0) + COALESCE(s."writeOffAmount", 0)) * target."exchangeRate",
        COALESCE(target_currency."decimalPlaces", 2))) AS amount_document,
      MAX(s."appliedDate") AS "lastSettlementDate"
    FROM "invoiceSettlement" s
    JOIN "salesInvoice" target ON target."id" = s."targetSalesInvoiceId"
      AND target."companyId" = s."companyId"
    LEFT JOIN "company" target_company ON target_company."id" = target."companyId"
    LEFT JOIN "currency" target_currency ON target_currency."code" = target."currencyCode"
      AND target_currency."companyGroupId" = target_company."companyGroupId"
    LEFT JOIN "payment" p ON p."id" = s."paymentId" AND p."companyId" = s."companyId"
    LEFT JOIN "memo" m ON m."id" = s."memoId" AND m."companyId" = s."companyId"
    LEFT JOIN "payment" vp ON vp."id" = s."appliedViaPaymentId" AND vp."companyId" = s."companyId"
    WHERE s."targetSalesInvoiceId" IS NOT NULL
      AND ((s."paymentId" IS NOT NULL AND p."status" = 'Posted')
        OR (s."memoId" IS NOT NULL AND m."status" = 'Posted'
          AND (s."appliedViaPaymentId" IS NULL OR vp."status" = 'Posted')))
    GROUP BY s."targetSalesInvoiceId", s."companyId"
  )
  SELECT
    si."id",
    si."invoiceId",
    CASE
      WHEN si."status" IN ('Draft','Pending','Voided','Return','Credit Note Issued') THEN si."status"::TEXT
      WHEN si."status" = 'Paid' THEN 'Paid'
      WHEN COALESCE(s.amount_document, 0) > 0
        AND amounts.total_document > 0 AND remaining.amount_document <= 0 THEN 'Paid'
      WHEN COALESCE(s.amount_document, 0) > 0 THEN 'Partially Paid'
      WHEN si."dateDue" < (now() AT TIME ZONE COALESCE(invoice_company."timezone", 'UTC'))::date AND si."status" = 'Submitted' THEN 'Overdue'
      ELSE si."status"::TEXT
    END AS status,
    si."customerId",
    si."customerReference",
    si."invoiceCustomerId",
    si."invoiceCustomerLocationId",
    si."invoiceCustomerContactId",
    si."paymentTermId",
    si."postingDate",
    si."dateIssued",
    si."dateDue",
    CASE
      WHEN si."status" = 'Paid' THEN si."datePaid"
      WHEN COALESCE(s.amount_document, 0) > 0
        AND amounts.total_document > 0 AND remaining.amount_document <= 0
        THEN COALESCE(s."lastSettlementDate", si."datePaid")
      ELSE si."datePaid"
    END AS "datePaid",
    si."locationId",
    si."currencyCode",
    COALESCE(sil."subtotal", 0) AS "subtotal",
    si."totalDiscount",
    COALESCE(sil."subtotal", 0) + tax.total_tax + COALESCE(ss."shippingCost", 0) AS "totalAmount",
    tax.total_tax AS "totalTax",
    CASE
      WHEN si."status" IN ('Paid', 'Voided') THEN 0
      ELSE remaining.amount_document / NULLIF(si."exchangeRate", 0)
    END AS "balance",
    si."exchangeRate",
    si."exchangeRateUpdatedAt",
    si."opportunityId",
    si."shipmentId",
    si."assignee",
    si."companyId",
    si."customFields",
    si."internalNotes",
    si."externalNotes",
    si."tags",
    si."createdAt",
    si."createdBy",
    si."updatedAt",
    si."updatedBy",
    sil."thumbnailPath",
    sil."itemType",
    COALESCE(sil."subtotal", 0) + tax.total_tax + COALESCE(ss."shippingCost", 0) AS "invoiceTotal",
    sil."lines",
    pt."name" AS "paymentTermName",
    si."status" AS "baseStatus"
  , si."automationHoldReason"
  , si."sentAt"
  , si."sentTo"
  , si."sendError"
  , (
      (si."status" = 'Draft' AND si."automationHoldReason" IS NOT NULL)
      OR (si."status" NOT IN ('Draft', 'Pending', 'Voided') AND si."sendError" IS NOT NULL AND si."sentAt" IS NULL)
      OR (si."status" NOT IN ('Draft', 'Pending', 'Voided') AND si."sentAt" IS NULL
        AND si."sendQueuedAt" < now() - interval '15 minutes')
    ) AS "needsReview"
  , c."name" AS "customerName"
  , ic."name" AS "invoiceCustomerName"
  , si."sendQueuedAt"
  , si."sendVia"
  , si."automateOn"
  -- It reads Scheduled only while its rental agreement still posts.
  , CASE WHEN si."automateOn" IS NOT NULL
      THEN sales_invoice_agreement_automation(si."id", si."companyId")
    END AS "agreementInvoiceAutomation"
  FROM "salesInvoice" si
  LEFT JOIN (
    SELECT
      sil."invoiceId",
      sil."companyId",
      MIN(CASE
        WHEN i."thumbnailPath" IS NULL AND mu."thumbnailPath" IS NOT NULL THEN mu."thumbnailPath"
        ELSE i."thumbnailPath"
      END) AS "thumbnailPath",
      SUM(
        COALESCE(sil."quantity", 0)*COALESCE(sil."unitPrice", 0)*(1 - COALESCE(sil."discountPercent", 0))
        + COALESCE(sil."addOnCost", 0)
        + COALESCE(sil."nonTaxableAddOnCost", 0)
        + COALESCE(sil."shippingCost", 0)
      ) AS "subtotal",
      SUM(
        COALESCE(sil."taxPercent", 0) * (
          COALESCE(sil."quantity", 0)*COALESCE(sil."unitPrice", 0)*(1 - COALESCE(sil."discountPercent", 0))
          + COALESCE(sil."addOnCost", 0)
          + COALESCE(sil."shippingCost", 0)
        )
      ) AS "totalTax",
      MIN(i."type") AS "itemType",
      ARRAY_AGG(
        json_build_object(
          'id', sil.id,
          'invoiceLineType', sil."invoiceLineType",
          'quantity', sil."quantity",
          'unitPrice', sil."unitPrice",
          'discountPercent', sil."discountPercent",
          'itemId', sil."itemId"
        )
      ) AS "lines"
    FROM "salesInvoiceLine" sil
    LEFT JOIN "item" i
      ON i."id" = sil."itemId"
    LEFT JOIN "modelUpload" mu ON mu.id = i."modelUploadId"
    GROUP BY sil."invoiceId", sil."companyId"
  ) sil ON sil."invoiceId" = si."id" AND sil."companyId" = si."companyId"
  LEFT JOIN "salesInvoiceShipment" ss ON ss."id" = si."id"
  LEFT JOIN "paymentTerm" pt ON pt."id" = si."paymentTermId"
  LEFT JOIN "customer" c ON c."id" = si."customerId"
    AND c."companyId" = si."companyId"
  LEFT JOIN "customer" ic ON ic."id" = si."invoiceCustomerId"
    AND ic."companyId" = si."companyId"
  LEFT JOIN settled s ON s."targetSalesInvoiceId" = si."id" AND s."companyId" = si."companyId"
  LEFT JOIN "company" invoice_company ON invoice_company."id" = si."companyId"
  LEFT JOIN "currency" invoice_currency ON invoice_currency."code" = si."currencyCode"
    AND invoice_currency."companyGroupId" = invoice_company."companyGroupId"
  -- Header shipping's tax: each line's share of it, weighted as
  -- allocateSalesHeaderShipping weights it (equal shares when every weight
  -- is zero), at the line's rate when it taxes shipping.
  LEFT JOIN LATERAL (
    SELECT COALESCE(
      SUM(w.weight * w."taxPercent") / NULLIF(SUM(w.weight), 0),
      AVG(w."taxPercent")
    ) AS rate
    FROM (
      SELECT
        COALESCE(l."quantity", 0) * COALESCE(l."unitPrice", 0) * (1 - COALESCE(l."discountPercent", 0))
          + COALESCE(l."shippingCost", 0) + COALESCE(l."addOnCost", 0) AS weight,
        CASE WHEN l."taxesShipping" THEN COALESCE(l."taxPercent", 0) ELSE 0 END AS "taxPercent"
      FROM "salesInvoiceLine" l
      WHERE l."invoiceId" = si."id"
        AND l."companyId" = si."companyId"
        AND l."invoiceLineType" <> 'Comment'
    ) w
  ) shipping_tax ON TRUE
  CROSS JOIN LATERAL (
    SELECT COALESCE(sil."totalTax", 0)
      + COALESCE(ss."shippingCost", 0) * COALESCE(shipping_tax.rate, 0) AS total_tax
  ) tax
  CROSS JOIN LATERAL (
    SELECT round((COALESCE(sil."subtotal", 0) + tax.total_tax + COALESCE(ss."shippingCost", 0)) * si."exchangeRate", COALESCE(invoice_currency."decimalPlaces", 2)) AS total_document
  ) amounts
  CROSS JOIN LATERAL (
    SELECT amounts.total_document - COALESCE(s.amount_document, 0) AS amount_document
  ) remaining;

-- A rental agreement can carry one edit of how the invoices it drafts print.
-- documentEdit has no foreign key, so this CHECK names every document type.
SET lock_timeout = '5s';

ALTER TABLE "documentEdit" DROP CONSTRAINT IF EXISTS "documentEdit_documentType_check";
ALTER TABLE "documentEdit" ADD CONSTRAINT "documentEdit_documentType_check" CHECK ("documentType" IN (
  'purchaseOrder', 'purchaseReturnOrder', 'purchasingRfq', 'quote',
  'salesOrder', 'salesReturnOrder', 'salesInvoice', 'packingSlip',
  'stockTransfer', 'jobTraveler', 'issue', 'productionRecord',
  'rentalAgreementInvoice'
));

-- The edit goes with its agreement. Its own trigger name keeps
-- "delete_document_edit" to one trigger per printed record's table.
DROP TRIGGER IF EXISTS "delete_rental_agreement_invoice_document_edit" ON "rentalAgreement";
CREATE TRIGGER "delete_rental_agreement_invoice_document_edit" AFTER DELETE ON "rentalAgreement"
  FOR EACH ROW EXECUTE FUNCTION public.delete_document_edit('rentalAgreementInvoice');

RESET lock_timeout;

-- An agreement's invoice wording for a line is written for that line's unit, so
-- changing a line's unit, whatever its status, drops the line's row in the same
-- write: the new unit never prints the old one's wording. Nothing may write documentEdit
-- through the API, so the function runs as its owner.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.drop_rental_line_invoice_wording() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE "documentEdit"
  SET "settings" = "settings" #- ARRAY['valueEdits', 'rows', 'line:' || NEW."id"],
      "updatedBy" = NEW."updatedBy",
      "updatedAt" = NOW()
  WHERE "companyId" = NEW."companyId"
    AND "documentType" = 'rentalAgreementInvoice'
    AND "documentId" = NEW."rentalAgreementId"
    AND "settings" -> 'valueEdits' -> 'rows' ? ('line:' || NEW."id");
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "drop_rental_line_invoice_wording" ON "rentalAgreementLine";
CREATE TRIGGER "drop_rental_line_invoice_wording"
  AFTER UPDATE OF "fixedAssetId" ON "rentalAgreementLine"
  FOR EACH ROW WHEN (OLD."fixedAssetId" IS DISTINCT FROM NEW."fixedAssetId")
  EXECUTE FUNCTION public.drop_rental_line_invoice_wording();

RESET lock_timeout;
