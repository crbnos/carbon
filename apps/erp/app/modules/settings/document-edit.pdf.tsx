// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { type Database, getCompanyTimeZone } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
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
  TAX_CODE_SUMMARY_SELECT,
  withFormatOverrides,
  withRevisionSuffix
} from "@carbon/documents/utils";
import { getCompanyFormats } from "@carbon/lib/document-edit.server";
import {
  loadSalesInvoiceDocument,
  loadTaxSummary,
  renderSalesInvoicePdf
} from "@carbon/lib/sales-invoice-document.server";
import { getLogger } from "@carbon/logger";
import type { JSONContent } from "@carbon/react";
import { datetime } from "@carbon/utils/datetime";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getPaymentTermsList } from "~/modules/accounting/accounting.service";
import {
  getShippingMethodsList,
  getShippingTermsList,
  getStockTransfer,
  getStockTransferLines
} from "~/modules/inventory/inventory.service";
import { renderPackingSlip } from "~/modules/inventory/packing-slip.pdf";
import { renderStockTransferPdf } from "~/modules/inventory/stock-transfer.pdf";
import {
  getSalesInvoice,
  getSalesInvoiceCustomerDetails,
  getSalesInvoiceLines,
  getSalesInvoiceShipment
} from "~/modules/invoicing/invoicing.service";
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
import {
  getPurchaseOrder,
  getPurchaseOrderApproval,
  getPurchaseOrderLines,
  getPurchaseOrderLocations,
  getPurchasingTerms
} from "~/modules/purchasing/purchasing.service";
import { renderIssuePdf } from "~/modules/quality/quality.pdf";
import {
  renderQuotePdf,
  renderRentalAgreementInvoicePdf,
  renderSalesOrderPdf,
  renderSalesReturnOrderPdf
} from "~/modules/sales/sales.pdf";
import {
  getQuote,
  getQuoteCustomerDetails,
  getQuotePayment,
  getQuoteShipment,
  getSalesOrder,
  getSalesOrderCustomerDetails,
  getSalesOrderLines,
  getSalesTerms
} from "~/modules/sales/sales.service";
import {
  getQuoteLinePricesByQuoteId,
  getQuoteLines
} from "~/modules/sales/sales.utils";
import { renderServiceJobEstimatePdf } from "~/modules/service/service.pdf";
import { getDatabaseClient } from "~/services/database.server";
import {
  getAccountsPayableBillingAddress,
  getAccountsReceivableBillingAddress,
  getCompany,
  getCompanySettings,
  getDocumentEditRecord
} from "./settings.service";
import { documentEditPermissions } from "./settings.utils";

const logger = getLogger("erp", "document-edit");

type Client = SupabaseClient<Database>;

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
  const { client, companyId, companyGroupId, role } = await authorize(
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

  return { client, companyGroupId, role, key, record: record.data };
}

/**
 * The formats of the draft on screen, as the editor sends them to a values
 * route (`usePrintedValues`).
 */
export function draftFormats(request: Request): FormatOverrides | undefined {
  return knownFormats(Object.fromEntries(new URL(request.url).searchParams));
}

/**
 * What a template preview prints on: the picked record, else the sample with the
 * real company branding. A draft can reword or hide anything, so printing it on a
 * real record is editing, not viewing: it needs Edit on templates and what
 * editing that record's document needs (`documentEditPermissions`).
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
    await authorize(
      request,
      Permissions.all(
        Permissions.Settings.DocumentTemplates.Edit,
        isDocumentEditType(documentType)
          ? documentEditPermissions[documentType]
          : {}
      )
    );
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

export interface PreviewEntity {
  id: string;
  label: string;
}

/** A recent record for the preview picker; `revisionId` only on revised types. */
type PreviewRow = {
  id: string | null;
  readableId: string | null;
  revisionId?: number | null;
};

/** What every previewed document prints, read once before its own data. */
type PreviewBase = {
  company: NonNullable<Awaited<ReturnType<typeof getCompany>>["data"]>;
  companySettings: Awaited<ReturnType<typeof getCompanySettings>>["data"];
  thumbnails: Record<string, string | null>;
};

interface DocumentEditPrinter {
  /** Prints one record with the given edit, through the renderer its file route uses. */
  render(
    client: Client,
    args: {
      documentId: string;
      companyId: string;
      companyGroupId: string;
      role: Database["public"]["Enums"]["role"] | null;
      edit: DocumentEdit | null;
      valueCollector?: ValueCollector;
    }
  ): Promise<Response>;
  /** Only for a type the template preview can print on a real record. */
  preview?: {
    /** The latest handful of records, for the preview picker. */
    previewRows(client: Client, companyId: string): Promise<PreviewRow[]>;
    /** The data props the PDF needs for one record, as its file route loads them; null when not found. */
    loadProps(
      client: Client,
      companyId: string,
      id: string,
      base: PreviewBase
    ): Promise<Record<string, unknown> | null>;
  };
}

const latest = { ascending: false };

/**
 * How each edit type prints. The picker is for sampling, not browsing.
 *
 * Purchase orders and quotes are revised: two revisions share a readable id,
 * so they read `revisionId` for the picker to label them apart. Sales orders
 * are NOT revised (the column exists but nothing writes it).
 */
const DOCUMENT_EDIT_PRINTERS: Record<DocumentEditType, DocumentEditPrinter> = {
  purchaseOrder: {
    render: async (
      client,
      { documentId: id, companyId, companyGroupId, edit, valueCollector }
    ) =>
      pdfResponse(
        await renderPurchaseOrderPdf(client, {
          companyId,
          companyGroupId,
          purchaseOrderId: id,
          edit,
          valueCollector
        })
      ),
    preview: {
      async previewRows(client, companyId) {
        const { data, error } = await client
          .from("purchaseOrders")
          .select("id, purchaseOrderId, revisionId")
          .eq("companyId", companyId)
          .order("createdAt", latest)
          .limit(6);
        if (error) throw error;
        return data.map((row) => ({
          id: row.id,
          readableId: row.purchaseOrderId,
          revisionId: row.revisionId
        }));
      },
      async loadProps(client, companyId, id, base) {
        const [order, lines, locations, terms, payment, ap, approval] =
          await Promise.all([
            getPurchaseOrder(client, id),
            getPurchaseOrderLines(client, id),
            getPurchaseOrderLocations(client, id),
            getPurchasingTerms(client, companyId),
            getPaymentTermsList(client, companyId),
            getAccountsPayableBillingAddress(client, companyId),
            getPurchaseOrderApproval(getCarbonServiceRole(), {
              companyId,
              purchaseOrderId: id,
              timezone: base.company.timezone,
              withSignature: true
            })
          ]);
        if (!order.data) return null;
        return {
          ...base,
          approval,
          purchaseOrder: order.data,
          purchaseOrderLines: lines.data ?? [],
          purchaseOrderLocations: locations.data,
          accountsPayableBillingAddress: base.companySettings
            ?.accountsPayableAddress
            ? ap.data
            : null,
          terms: (terms?.data?.purchasingTerms ?? {}) as JSONContent,
          paymentTerms: payment.data ?? []
        };
      }
    }
  },
  purchaseReturnOrder: {
    render: async (
      client,
      { documentId: id, companyId, companyGroupId, edit, valueCollector }
    ) =>
      pdfResponse(
        await renderPurchaseReturnOrderPdf(client, {
          companyId,
          companyGroupId,
          purchaseReturnOrderId: id,
          edit,
          valueCollector
        })
      )
  },
  purchasingRfq: {
    render: async (
      client,
      { documentId: id, companyId, edit, valueCollector }
    ) =>
      pdfResponse(
        await renderPurchasingRfqPdf(client, {
          companyId,
          purchasingRfqId: id,
          edit,
          valueCollector
        })
      )
  },
  quote: {
    render: (
      client,
      { documentId: id, companyId, companyGroupId, edit, valueCollector }
    ) =>
      renderQuotePdf(client, {
        id,
        companyId,
        companyGroupId,
        edit,
        valueCollector
      }),
    preview: {
      async previewRows(client, companyId) {
        const { data, error } = await client
          .from("quotes")
          .select("id, quoteId, revisionId")
          .eq("companyId", companyId)
          .order("createdAt", latest)
          .limit(6);
        if (error) throw error;
        return data.map((row) => ({
          id: row.id,
          readableId: row.quoteId,
          revisionId: row.revisionId
        }));
      },
      async loadProps(client, companyId, id, base) {
        const [
          quote,
          lines,
          prices,
          locations,
          payment,
          shipment,
          terms,
          paymentTerms,
          shipping,
          timeZone
        ] = await Promise.all([
          getQuote(client, id),
          getQuoteLines(client, id),
          getQuoteLinePricesByQuoteId(client, id),
          getQuoteCustomerDetails(client, id),
          getQuotePayment(client, id),
          getQuoteShipment(client, id),
          getSalesTerms(client, companyId),
          getPaymentTermsList(client, companyId),
          getShippingMethodsList(client, companyId),
          getCompanyTimeZone(client, companyId)
        ]);
        if (!quote.data) return null;
        // The document's own stamped rate — never a live lookup, so a reprint
        // can't silently change. Legacy pre-stamping quotes (null) render at 1,
        // consistent with their line snapshots' default.
        const exchangeRate = quote.data.exchangeRate ?? 1;
        return {
          ...base,
          exchangeRate,
          printDate: datetime.today(timeZone).toString(),
          // A quote has no document date; its codes are read on today.
          taxCodes: await previewTaxCodes(companyId, lines.data),
          taxDate: datetime.today(timeZone).toString(),
          quote: quote.data,
          quoteLines: lines.data ?? [],
          quoteLinePrices: prices.data ?? [],
          quoteCustomerDetails: locations.data,
          payment: payment?.data,
          shipment: shipment?.data,
          terms: (terms?.data?.salesTerms ?? {}) as JSONContent,
          paymentTerms: paymentTerms.data ?? [],
          shippingMethods: shipping.data ?? []
        };
      }
    }
  },
  salesOrder: {
    render: (
      client,
      { documentId: id, companyId, companyGroupId, edit, valueCollector }
    ) =>
      renderSalesOrderPdf(client, {
        id,
        companyId,
        companyGroupId,
        edit,
        valueCollector
      }),
    preview: {
      async previewRows(client, companyId) {
        const { data, error } = await client
          .from("salesOrders")
          .select("id, salesOrderId")
          .eq("companyId", companyId)
          .order("createdAt", latest)
          .limit(6);
        if (error) throw error;
        return data.map((row) => ({
          id: row.id,
          readableId: row.salesOrderId
        }));
      },
      async loadProps(client, companyId, id, base) {
        const [order, lines, locations, terms, payment, shipping, ar] =
          await Promise.all([
            getSalesOrder(client, id),
            getSalesOrderLines(client, id),
            getSalesOrderCustomerDetails(client, id),
            getSalesTerms(client, companyId),
            getPaymentTermsList(client, companyId),
            getShippingMethodsList(client, companyId),
            getAccountsReceivableBillingAddress(client, companyId)
          ]);
        if (!order.data) return null;
        return {
          ...base,
          taxCodes: await previewTaxCodes(companyId, lines.data),
          taxDate:
            order.data.orderDate ??
            datetime.today(base.company.timezone ?? "UTC").toString(),
          salesOrder: order.data,
          salesOrderLines: lines.data ?? [],
          salesOrderLocations: locations.data,
          accountsReceivableBillingAddress: base.companySettings
            ?.accountsReceivableAddress
            ? ar.data
            : null,
          terms: (terms?.data?.salesTerms ?? {}) as JSONContent,
          paymentTerms: payment.data ?? [],
          shippingMethods: shipping.data ?? []
        };
      }
    }
  },
  salesReturnOrder: {
    render: (
      client,
      { documentId: id, companyId, companyGroupId, edit, valueCollector }
    ) =>
      renderSalesReturnOrderPdf(client, {
        id,
        companyId,
        companyGroupId,
        edit,
        valueCollector
      })
  },
  salesInvoice: {
    render: async (
      client,
      { documentId: id, companyId, companyGroupId, edit, valueCollector }
    ) => {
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
    },
    preview: {
      async previewRows(client, companyId) {
        const { data, error } = await client
          .from("salesInvoices")
          .select("id, invoiceId")
          .eq("companyId", companyId)
          .order("createdAt", latest)
          .limit(6);
        if (error) throw error;
        return data.map((row) => ({
          id: row.id,
          readableId: row.invoiceId
        }));
      },
      async loadProps(client, companyId, id, base) {
        const [
          invoice,
          lines,
          locations,
          shipment,
          terms,
          payment,
          shipping,
          shippingTerms,
          ar
        ] = await Promise.all([
          getSalesInvoice(client, id),
          getSalesInvoiceLines(client, id),
          getSalesInvoiceCustomerDetails(client, id),
          getSalesInvoiceShipment(client, id),
          getSalesTerms(client, companyId),
          getPaymentTermsList(client, companyId),
          getShippingMethodsList(client, companyId),
          getShippingTermsList(client, companyId),
          getAccountsReceivableBillingAddress(client, companyId)
        ]);
        if (!invoice.data) return null;
        const tax = await loadTaxSummary({
          // The caller checked `update: settings`; the tax tables need
          // accounting, sales or purchasing view.
          taxClient: getCarbonServiceRole(),
          companyId,
          invoiceId: id,
          company: base.company,
          salesInvoice: invoice.data,
          lines: lines.data ?? [],
          headerShipping:
            (shipment.data?.shippingCost ?? 0) *
            (invoice.data.exchangeRate ?? 1),
          currencyDecimals: null
        });
        return {
          ...base,
          ...tax,
          salesInvoice: invoice.data,
          salesInvoiceLines: lines.data ?? [],
          salesInvoiceLocations: locations.data,
          salesInvoiceShipment: shipment.data,
          accountsReceivableBillingAddress: base.companySettings
            ?.accountsReceivableAddress
            ? ar.data
            : null,
          terms: (terms?.data?.salesTerms ?? {}) as JSONContent,
          paymentTerms: payment.data ?? [],
          shippingMethods: shipping.data ?? [],
          shippingTerms: shippingTerms.data ?? []
        };
      }
    }
  },
  packingSlip: {
    render: (
      client,
      { documentId: id, companyId, role, edit, valueCollector }
    ) =>
      renderPackingSlip({
        client,
        role,
        serviceRole: getCarbonServiceRole(),
        companyId,
        shipmentId: id,
        edit,
        valueCollector
      })
  },
  stockTransfer: {
    render: (client, { documentId: id, companyId, edit, valueCollector }) =>
      renderStockTransferPdf(client, {
        companyId,
        stockTransferId: id,
        edit,
        valueCollector
      }),
    preview: {
      async previewRows(client, companyId) {
        const { data, error } = await client
          .from("stockTransfer")
          .select("id, stockTransferId")
          .eq("companyId", companyId)
          .order("createdAt", latest)
          .limit(6);
        if (error) throw error;
        return data.map((row) => ({
          id: row.id,
          readableId: row.stockTransferId
        }));
      },
      async loadProps(client, _companyId, id, base) {
        const [transfer, lines] = await Promise.all([
          getStockTransfer(client, id),
          getStockTransferLines(client, id)
        ]);
        if (!transfer.data) return null;
        const location = await client
          .from("location")
          .select("*")
          .eq("id", transfer.data.locationId)
          .single();
        return {
          ...base,
          stockTransfer: transfer.data,
          stockTransferLines: lines.data ?? [],
          location: location.data
        };
      }
    }
  },
  jobTraveler: {
    // The traveler routes read as the service role, scoped to the company.
    render: async (
      _client,
      { documentId: id, companyId, edit, valueCollector }
    ) =>
      pdfResponse(
        await renderJobTravelerPdf(getCarbonServiceRole(), {
          companyId,
          jobId: id,
          edit,
          valueCollector
        })
      )
  },
  issue: {
    render: (client, { documentId: id, companyId, edit, valueCollector }) =>
      renderIssuePdf(client, {
        companyId,
        issueId: id,
        edit,
        valueCollector
      })
  },
  productionRecord: {
    // `documentId` is the job's row id: the editor previews its live record.
    render: async (
      client,
      { documentId: id, companyId, edit, valueCollector }
    ) => {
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
  },
  rentalAgreementInvoice: {
    // `documentId` is the agreement's row id: a sample of its next invoice.
    render: (
      client,
      { documentId: id, companyId, companyGroupId, edit, valueCollector }
    ) =>
      renderRentalAgreementInvoicePdf(client, {
        id,
        companyId,
        companyGroupId,
        edit,
        valueCollector
      })
  },
  serviceJobEstimate: {
    // `documentId` is the service job's row id.
    render: async (
      client,
      { documentId: id, companyId, companyGroupId, edit, valueCollector }
    ) => {
      const rendered = await renderServiceJobEstimatePdf(client, {
        id,
        companyId,
        companyGroupId,
        edit,
        valueCollector
      });
      if (!rendered) throw new Response("Document not found", { status: 404 });
      return pdfResponse({ body: rendered.pdf, fileName: rendered.fileName });
    }
  }
};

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
    role: Database["public"]["Enums"]["role"] | null;
    edit: DocumentEdit | null;
    valueCollector?: ValueCollector;
  }
): Promise<Response> {
  const { documentType, ...printArgs } = args;
  return DOCUMENT_EDIT_PRINTERS[documentType].render(client, printArgs);
}

/** The preview loaders of a template type; none for a type no record previews. */
function previewOf(documentType: DocumentTemplateType) {
  return isDocumentEditType(documentType)
    ? DOCUMENT_EDIT_PRINTERS[documentType].preview
    : undefined;
}

/** Recent records of a document type, to populate the preview record picker. */
export async function listPreviewEntities(
  client: Client,
  companyId: string,
  documentType: DocumentTemplateType
): Promise<PreviewEntity[]> {
  const rows = await previewOf(documentType)?.previewRows(client, companyId);
  return (rows ?? []).flatMap(({ id, readableId, revisionId }) =>
    id ? [{ id, label: withRevisionSuffix(readableId, revisionId) || id }] : []
  );
}

const emptyThumbnails: Record<string, string | null> = {};

/**
 * The codes a picked quote's or order's lines name, for its tax summary, as the
 * PDF route reads them. Service role: the caller checked `update: settings`,
 * and the tax tables need accounting, sales or purchasing view.
 */
async function previewTaxCodes(
  companyId: string,
  lines: ReadonlyArray<{ taxCodeId: string | null }> | null
) {
  const taxCodeIds = [
    ...new Set(
      (lines ?? []).flatMap((line) => (line.taxCodeId ? [line.taxCodeId] : []))
    )
  ];
  if (taxCodeIds.length === 0) return null;
  const taxCodes = await getCarbonServiceRole()
    .from("taxCode")
    .select(TAX_CODE_SUMMARY_SELECT)
    .eq("companyId", companyId)
    .in("id", taxCodeIds);
  if (taxCodes.error) throw taxCodes.error;
  return taxCodes.data;
}

/**
 * Fetch the real data props a document's PDF needs for a record id, mirroring
 * the live PDF route loaders. Returns null when unsupported / not found, so the
 * preview falls back to sample data.
 */
export async function buildPreviewProps(
  client: Client,
  companyId: string,
  documentType: DocumentTemplateType,
  id: string
): Promise<Record<string, unknown> | null> {
  const preview = previewOf(documentType);
  if (!preview) return null;
  const [company, companySettings] = await Promise.all([
    getCompany(client, companyId),
    getCompanySettings(client, companyId)
  ]);
  if (!company.data) return null;
  return preview.loadProps(client, companyId, id, {
    company: company.data,
    companySettings: companySettings.data,
    thumbnails: emptyThumbnails
  });
}
