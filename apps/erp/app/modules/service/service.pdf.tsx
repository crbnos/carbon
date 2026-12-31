// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { getCompanyTimeZone } from "@carbon/database";
import { sumDecimals } from "@carbon/database/precision";
import type { ServiceJobEstimate } from "@carbon/documents/pdf";
import { ensureFont, ServiceJobEstimatePDF } from "@carbon/documents/pdf";
import type { DocumentEdit, ValueCollector } from "@carbon/documents/template";
import { formatDocumentDate, numberLocale } from "@carbon/documents/utils";
import { getPrintedDocument } from "@carbon/lib/document-edit.server";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import {
  cldrCurrencyDecimals,
  formatMoney,
  formatQuantity,
  rateFormatOptions
} from "@carbon/utils/format";
import { renderToStream } from "@react-pdf/renderer";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getCurrencyByCode } from "~/modules/accounting/accounting.service";
import { getCompany } from "~/modules/settings/settings.service";
import { getServiceJob, getServiceJobEstimateLines } from "./service.service";

const logger = getLogger("erp", "service-job-estimate", "pdf");

type EstimatePdfArgs = {
  id: string;
  companyId: string;
  companyGroupId: string;
  /** Draft edits to preview; omitted, the saved ones are read. */
  edit?: DocumentEdit | null;
  valueCollector?: ValueCollector;
};

/** A rendered estimate: the PDF, its file name and what it shows. */
export type RenderedServiceJobEstimate = {
  pdf: Buffer;
  fileName: string;
  estimate: ServiceJobEstimate;
  companyName: string;
};

/**
 * A service job's estimate as a PDF: its estimate lines at their prices, the
 * customer, the site, the unit and its warranty. Amounts are in the company's
 * base currency. Null when the job is not the company's or cannot be read.
 * Shared by the Preview route and the estimate email.
 */
export async function renderServiceJobEstimatePdf(
  client: SupabaseClient<Database>,
  { id, companyId, companyGroupId, edit, valueCollector }: EstimatePdfArgs
): Promise<RenderedServiceJobEstimate | null> {
  const [company, job, lines] = await Promise.all([
    getCompany(client, companyId),
    getServiceJob(client, id),
    getServiceJobEstimateLines(client, id)
  ]);
  if (
    company.error ||
    job.error ||
    lines.error ||
    !company.data ||
    !job.data ||
    job.data.companyId !== companyId
  ) {
    logger.error("Failed to load the service job for its estimate", {
      companyId,
      serviceJobId: id,
      error: company.error ?? job.error ?? lines.error
    });
    return null;
  }

  const [site, currency, timeZone, { template, formats }] = await Promise.all([
    job.data.customerLocationId
      ? client
          .from("customerLocation")
          .select(
            "name, address:address!customerLocation_addressId_fkey(addressLine1, city, stateProvince, postalCode)"
          )
          .eq("id", job.data.customerLocationId)
          .eq("companyId", companyId)
          .maybeSingle()
      : null,
    getCurrencyByCode(client, companyGroupId, company.data.baseCurrencyCode),
    getCompanyTimeZone(client, companyId),
    getPrintedDocument(
      client,
      { companyId, documentType: "serviceJobEstimate", documentId: id },
      edit
    )
  ]);

  const currencyCode = company.data.baseCurrencyCode;
  const decimals =
    currency.data?.decimalPlaces ?? cldrCurrencyDecimals(currencyCode);
  const money = (value: number) =>
    formatMoney(value, numberLocale(formats), currencyCode, decimals);
  // A unit price is a rate: it keeps the digits past the currency's own.
  const price = new Intl.NumberFormat(
    numberLocale(formats),
    rateFormatOptions(currencyCode, decimals)
  );
  const date = (value: string | null) =>
    value ? formatDocumentDate(value, formats) : null;

  const address = site?.data?.address;
  const siteAddress =
    [
      address?.addressLine1,
      address?.city,
      address?.stateProvince,
      address?.postalCode
    ]
      .filter(Boolean)
      .join(", ") || null;

  // A line with no item is Labor: hours at the job's bill rate.
  const priced = (lines.data ?? []).map((line) => ({
    id: line.id,
    description: line.description || line.item?.name || line.itemId || "Labor",
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    amount: line.quantity * line.unitPrice,
    isLabor: !line.itemId
  }));
  const asset = job.data.customerAsset;

  const estimate: ServiceJobEstimate = {
    serviceJobId: job.data.serviceJobId,
    date: date(datetime.today(timeZone).toString()) ?? "",
    customerName: job.data.customer?.name ?? null,
    siteName: site?.data?.name ?? null,
    siteAddress,
    itemName:
      [job.data.item?.readableIdWithRevision, job.data.item?.name]
        .filter(Boolean)
        .join(" ") || null,
    serial: job.data.trackedEntity?.readableId ?? null,
    laborWarranty: date(asset?.laborWarrantyEndDate ?? null),
    partsWarranty: date(asset?.partsWarrantyEndDate ?? null),
    lines: priced.map((line) => ({
      id: line.id,
      description: line.description,
      quantity: formatQuantity(line.quantity, numberLocale(formats)),
      unitPrice: price.format(line.unitPrice),
      amount: money(line.amount),
      isLabor: line.isLabor
    })),
    total: money(sumDecimals(priced.map((line) => line.amount)))
  };

  await ensureFont(template.settings.fontFamily);
  const stream = await renderToStream(
    <ServiceJobEstimatePDF
      company={company.data as any}
      estimate={estimate}
      template={template}
      valueCollector={valueCollector}
    />
  );
  const pdf: Buffer = await new Promise((resolve, reject) => {
    const buffers: Uint8Array[] = [];
    stream.on("data", (data) => {
      buffers.push(data);
    });
    stream.on("end", () => {
      resolve(Buffer.concat(buffers));
    });
    stream.on("error", reject);
  });

  return {
    pdf,
    fileName: `${company.data.name} - Estimate ${job.data.serviceJobId}.pdf`,
    estimate,
    companyName: company.data.name
  };
}
