// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import type { Database } from "@carbon/database";
import { DOCUMENT_PDFS } from "@carbon/documents/pdf";
import type {
  DocumentEdit,
  DocumentEditType,
  DocumentTemplateType,
  ValueCollector
} from "@carbon/documents/template";
import { isDocumentEditType } from "@carbon/documents/template";
import {
  type FormatOverrides,
  knownFormats,
  withFormatOverrides
} from "@carbon/documents/utils";
import { getCompanyFormats } from "@carbon/lib/document-edit.server";
import {
  loadSalesInvoiceDocument,
  renderSalesInvoicePdf
} from "@carbon/lib/sales-invoice-document.server";
import { getLogger } from "@carbon/logger";
import type { SupabaseClient } from "@supabase/supabase-js";
import { renderPackingSlip } from "~/modules/inventory/packing-slip.pdf";
import { renderStockTransferPdf } from "~/modules/inventory/stock-transfer.pdf";
import {
  renderJobTravelerPdf,
  renderProductionRecordPdf
} from "~/modules/production/production.pdf";
import { getLiveProductionRecordPrintSource } from "~/modules/production/production.service";
import {
  renderPurchaseOrderPdf,
  renderPurchaseReturnOrderPdf,
  renderPurchasingRfqPdf
} from "~/modules/purchasing/purchasing.pdf";
import { renderIssuePdf } from "~/modules/quality/quality.pdf";
import {
  renderQuotePdf,
  renderRentalAgreementInvoicePdf,
  renderSalesOrderPdf,
  renderSalesReturnOrderPdf
} from "~/modules/sales/sales.pdf";
import { getDatabaseClient } from "~/services/database.server";
import {
  buildPreviewProps,
  getCompany,
  getDocumentEditRecord
} from "./settings.service";
import { documentEditPermissions } from "./settings.utils";

const logger = getLogger("erp", "document-edit");

/**
 * The checks every route that prints a draft shares: the document exists in the
 * caller's company, and the caller may edit it.
 */
export async function requireDocumentEditRecord(
  request: Request,
  params: { type?: string; id?: string }
) {
  const { type, id } = params;
  if (!type || !isDocumentEditType(type) || !id) {
    throw new Response("Document not found", { status: 404 });
  }
  const { client, companyId, companyGroupId } = await authorize(
    request,
    documentEditPermissions[type]
  );

  const key = { companyId, documentType: type, documentId: id };
  const record = await getDocumentEditRecord(client, companyId, type, id);
  if (record.error) {
    logger.error("Failed to read the document", {
      ...key,
      error: record.error
    });
    throw new Response("The document could not be read.", { status: 500 });
  }
  if (!record.data) throw new Response("Document not found", { status: 404 });

  return { client, companyGroupId, key, record: record.data };
}

/**
 * The formats of the draft on screen, as the editor sends them to a values
 * route (`useLoadPrintedValues`).
 */
export function draftFormats(request: Request): FormatOverrides | undefined {
  return knownFormats(Object.fromEntries(new URL(request.url).searchParams));
}

/**
 * What a template preview prints on: the picked record, else the sample with the
 * real company branding. A draft can reword or hide anything, so printing it on a
 * real record is editing, not viewing.
 */
export async function templatePreviewProps(
  request: Request,
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    documentType: DocumentTemplateType;
    previewId: string | null;
    /** The draft's own formats; a missing one follows the company. */
    formats: FormatOverrides | undefined;
  }
): Promise<Record<string, unknown>> {
  const { companyId, documentType, previewId } = args;
  if (previewId) {
    await authorize(request, { "settings.documentTemplates": "Edit" });
  }
  const [companyFormats, real] = await Promise.all([
    getCompanyFormats(client, companyId),
    previewId
      ? buildPreviewProps(client, companyId, documentType, previewId)
      : null
  ]);
  const formats = withFormatOverrides(companyFormats, args.formats);
  if (real) return { ...real, formats };
  const { sample } = DOCUMENT_PDFS[documentType];
  const company = await getCompany(client, companyId);
  return { ...sample, company: company.data ?? sample.company, formats };
}

function pdfResponse({ body, fileName }: { body: Buffer; fileName: string }) {
  return new Response(new Uint8Array(body), {
    status: 200,
    headers: new Headers({
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${fileName}"`
    })
  });
}

/**
 * One document of a record, printed with the given edits instead of its saved
 * ones: the preview of the "Edit document" modal. Each type goes through the
 * same renderer its file route uses, so the preview matches the real PDF.
 */
export async function renderDocumentWithEdit(
  client: SupabaseClient<Database>,
  args: {
    documentType: DocumentEditType;
    documentId: string;
    companyId: string;
    companyGroupId: string;
    edit: DocumentEdit | null;
    valueCollector?: ValueCollector;
  }
): Promise<Response> {
  const { documentType, documentId: id, companyId, companyGroupId } = args;
  const { edit, valueCollector } = args;

  switch (documentType) {
    case "purchaseOrder":
      return pdfResponse(
        await renderPurchaseOrderPdf(client, {
          companyId,
          companyGroupId,
          purchaseOrderId: id,
          edit,
          valueCollector
        })
      );
    case "purchaseReturnOrder":
      return pdfResponse(
        await renderPurchaseReturnOrderPdf(client, {
          companyId,
          companyGroupId,
          purchaseReturnOrderId: id,
          edit,
          valueCollector
        })
      );
    case "purchasingRfq":
      return pdfResponse(
        await renderPurchasingRfqPdf(client, {
          companyId,
          purchasingRfqId: id,
          edit,
          valueCollector
        })
      );
    case "quote":
      return renderQuotePdf(client, {
        id,
        companyId,
        companyGroupId,
        edit,
        valueCollector
      });
    case "salesOrder":
      return renderSalesOrderPdf(client, {
        id,
        companyId,
        companyGroupId,
        edit,
        valueCollector
      });
    case "salesReturnOrder":
      return renderSalesReturnOrderPdf(client, {
        id,
        companyId,
        companyGroupId,
        edit,
        valueCollector
      });
    case "salesInvoice": {
      const { pdfProps, fileName } = await loadSalesInvoiceDocument({
        client,
        taxClient: getCarbonServiceRole(),
        companyId,
        companyGroupId,
        invoiceId: id,
        edit
      });
      return pdfResponse({
        body: await renderSalesInvoicePdf({ ...pdfProps, valueCollector }),
        fileName
      });
    }
    case "packingSlip":
      return renderPackingSlip({
        client,
        serviceRole: getCarbonServiceRole(),
        companyId,
        shipmentId: id,
        edit,
        valueCollector
      });
    case "stockTransfer":
      return renderStockTransferPdf(client, {
        companyId,
        stockTransferId: id,
        edit,
        valueCollector
      });
    case "jobTraveler":
      // The traveler routes read as the service role, scoped to the company.
      return pdfResponse(
        await renderJobTravelerPdf(getCarbonServiceRole(), {
          companyId,
          jobId: id,
          edit,
          valueCollector
        })
      );
    case "issue":
      return renderIssuePdf(client, {
        companyId,
        issueId: id,
        edit,
        valueCollector
      });
    case "productionRecord": {
      // `documentId` is the job's row id: the editor previews its live record.
      const source = await getLiveProductionRecordPrintSource(
        getDatabaseClient(),
        companyId,
        id
      );
      if (!source) throw new Response("Document not found", { status: 404 });
      return pdfResponse(
        await renderProductionRecordPdf(client, {
          companyId,
          source,
          edit,
          valueCollector
        })
      );
    }
    case "rentalAgreementInvoice":
      // `documentId` is the agreement's row id: a sample of its next invoice.
      return renderRentalAgreementInvoicePdf(client, {
        id,
        companyId,
        companyGroupId,
        edit,
        valueCollector
      });
  }
}
