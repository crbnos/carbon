// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type ProductionRecordColumnKey,
  type ProductionRecordFormat,
  type ProductionRecordValue,
  productionRecordHeader,
  productionRecordSections
} from "@carbon/database/production-record";
import type {
  ProductionRecordPdfColumn,
  ProductionRecordPdfTable,
  ProductionRecordSignature
} from "@carbon/documents/pdf";
import { ensureFont, ProductionRecordPDF } from "@carbon/documents/pdf";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import { formatQuantity } from "@carbon/utils/format";
import { getPreferenceHeaders } from "@carbon/utils/headers";
import { renderToStream } from "@react-pdf/renderer";
import type { LoaderFunctionArgs } from "react-router";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";
import { getProductionRecordDownload } from "~/utils/production-record.server";

const logger = getLogger("erp", "production", "record-pdf");

// Ids, dates, units and figures take their own width; text shares the rest.
const COLUMN_SIZES: Record<
  ProductionRecordColumnKey,
  ProductionRecordPdfColumn["size"]
> = {
  date: "fit",
  step: "fill",
  item: "fit",
  description: "fill",
  batch: "fit",
  unit: "fit",
  quantity: "fit",
  reason: "fill",
  people: "fill",
  equipment: "fill",
  materials: "fill",
  receipt: "fit",
  purchaseOrder: "fit",
  storageUnit: "fit"
};

export async function loader(args: LoaderFunctionArgs) {
  const { request } = args;
  const {
    data: { jobReadableId, record, selected, supersededBy },
    auth: { api, client, companyId }
  } = await getProductionRecordDownload(args, "PDF");

  const [company, companySettings, timeZone] = await Promise.all([
    api.settings.getCompany({}),
    api.settings.getCompanySettings({}),
    getCompanyTimeZone(client, companyId)
  ]);
  if (company.error || !company.data || companySettings.error) {
    logger.error("Failed to load the company for the production record PDF", {
      companyId,
      jobReadableId,
      error: company.error ?? companySettings.error
    });
    throw new Response("The production record could not be printed", {
      status: 500
    });
  }

  const { locale } = getPreferenceHeaders(request);
  const day = (instant: string | null | undefined) =>
    instant ? datetime.businessDay(instant, timeZone).toString() : "";
  const text = (
    format: ProductionRecordFormat,
    value: ProductionRecordValue
  ): string => {
    if (value === null) return "";
    if (Array.isArray(value)) return value.join(", ");
    if (format === "quantity") return formatQuantity(Number(value), locale);
    if (format === "days") return value === 1 ? "1 day" : `${value} days`;
    return String(value);
  };

  const identification = [
    ...productionRecordHeader(record).map((field) => ({
      label: field.label,
      value:
        `${text(field.format, field.value)} ${field.unit ?? ""}`.trim() || "—"
    })),
    ...record.job.customFields.map((field) => ({
      label: field.name,
      value: field.value
    }))
  ];
  // The heading is presentation: read at print time, never in the snapshot.
  const title =
    companySettings.data?.productionRecordTitle?.trim() || "Production Record";
  const subtitle =
    companySettings.data?.productionRecordSubtitle?.trim() || null;

  const sections: ProductionRecordPdfTable[] = productionRecordSections(
    record
  ).map((section, index) => ({
    title: `${index + 1}. ${section.title}`,
    columns: section.columns.map((column): ProductionRecordPdfColumn => ({
      label: column.label,
      size: COLUMN_SIZES[column.key],
      align: column.format === "quantity" ? "right" : "left",
      holdsIds: column.format === "id"
    })),
    rows: section.rows.map((cells) =>
      section.columns.map((column, i) => text(column.format, cells[i] ?? null))
    )
  }));

  const signatures: ProductionRecordSignature[] = [
    {
      heading: "Reviewed by",
      name: selected?.reviewedByName ?? "",
      date: day(selected?.reviewedAt)
    },
    {
      heading: "Confirmed by",
      name: selected?.confirmedByName ?? "",
      date: day(selected?.confirmedAt)
    }
  ];

  const documentId = !selected
    ? `${jobReadableId} · Live · Not confirmed ·`
    : selected.status === "Reviewed"
      ? `${jobReadableId} · v${selected.version} · Not confirmed ·`
      : selected.status === "Superseded"
        ? `${jobReadableId} · v${selected.version} · superseded${supersededBy ? ` by v${supersededBy.version}` : ""} ·`
        : `${jobReadableId} · v${selected.version} · locked ${day(selected.confirmedAt)} ·`;
  const notice =
    selected?.status !== "Superseded"
      ? null
      : supersededBy
        ? `Superseded by version ${supersededBy.version} on ${day(supersededBy.confirmedAt)}`
        : "Superseded";
  const fileVersion = selected ? `v${selected.version}` : "live";

  await ensureFont();
  const stream = await renderToStream(
    <ProductionRecordPDF
      company={company.data as any}
      title={title}
      subtitle={subtitle}
      documentId={documentId}
      notice={notice}
      identification={identification}
      correctionReason={selected?.correctionReason ?? null}
      sections={sections}
      signatures={signatures}
    />
  );

  const body: Buffer = await new Promise((resolve, reject) => {
    const buffers: Uint8Array[] = [];
    stream.on("data", (data) => buffers.push(data));
    stream.on("end", () => resolve(Buffer.concat(buffers)));
    stream.on("error", reject);
  });

  return new Response(new Uint8Array(body), {
    status: 200,
    headers: new Headers({
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${jobReadableId} production record ${fileVersion}.pdf"`
    })
  });
}
