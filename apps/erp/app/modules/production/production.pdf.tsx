// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  type ProductionRecordColumnKey,
  type ProductionRecordFormat,
  type ProductionRecordSection,
  type ProductionRecordValue,
  productionRecordSections
} from "@carbon/database/production-record";
import type {
  JobTravelerMaterial,
  ProductionRecordPrint,
  ProductionRecordPrintColumn,
  ProductionRecordPrintTable,
  ProductionRecordTableKey
} from "@carbon/documents/pdf";
import {
  buildJobTravelerVars,
  documentChrome,
  ensureFont,
  Footer,
  getSafeFontFamily,
  JobTravelerPageContent,
  ProductionRecordPDF
} from "@carbon/documents/pdf";
import {
  collectSectionIds,
  type DocumentEdit,
  type DocumentTemplate,
  documentValues,
  jobTravelerTexts,
  type ValueCollector
} from "@carbon/documents/template";
import { storage } from "@carbon/files";
import { getPrintedTemplate } from "@carbon/lib/document-edit.server";
import { getLogger } from "@carbon/logger";
import type { JSONContent } from "@carbon/react";
import { indexBy, pluckUnique } from "@carbon/utils/arrays";
import { flattenTree, generateBomIds } from "@carbon/utils/bom";
import { datetime } from "@carbon/utils/datetime";
import { formatQuantity } from "@carbon/utils/format";
import { groupBy } from "@carbon/utils/object";
import {
  Document,
  Page,
  renderToStream,
  StyleSheet
} from "@react-pdf/renderer";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PDFDocument, PageSizes } from "pdf-lib";
import {
  getCompany,
  getCompanySettings,
  resolveSections
} from "~/modules/settings/settings.service";
import {
  getBase64ImageFromSupabase,
  getCompanyTimeZone
} from "~/modules/shared/shared.service";
import {
  getJob,
  getJobOperationsByMethodIds,
  getTrackedEntityByJobId,
  getTravelerPacketJobs
} from "./production.service";
import {
  getJobMethodTree,
  planTravelerPacket,
  type TravelerPacketPart
} from "./production.utils";
import type { ProductionRecordPageData } from "./types";

const logger = getLogger("erp", "production", "pdf");

/**
 * A job's traveler: one page per make method, or only `jobMakeMethodId`'s page.
 * Both traveler routes render through here, so the company's Job Traveler
 * template (blocks, work instructions, header, footer, font) and its traveler
 * settings apply to every link. Throws a 404 for a job or method of another
 * company, and an error when a record cannot be read.
 */
export async function renderJobTravelerPdf(
  client: SupabaseClient<Database>,
  {
    companyId,
    jobId,
    jobMakeMethodId,
    locale,
    edit,
    valueCollector
  }: {
    companyId: string;
    jobId: string;
    jobMakeMethodId?: string;
    locale: string;
    /** Draft edits to preview; omitted, the saved ones are read. */
    edit?: DocumentEdit | null;
    valueCollector?: ValueCollector;
  }
): Promise<{ body: Buffer; fileName: string }> {
  const job = await getJob(client, jobId);
  if (job.error || !job.data) {
    logger.error("Failed to load job", { error: job.error });
    throw new Error("Failed to load job");
  }
  // Every read below is keyed off this job and runs as the service role.
  if (job.data.companyId !== companyId) {
    logger.error("Job does not belong to this company", { companyId, jobId });
    throw new Response("Not found", { status: 404 });
  }

  let makeMethodQuery = client
    .from("jobMakeMethod")
    .select("*, ...item(itemType:type)")
    .eq("jobId", jobId)
    .eq("companyId", companyId);
  if (jobMakeMethodId) {
    makeMethodQuery = makeMethodQuery.eq("id", jobMakeMethodId);
  }
  const jobMakeMethods = await makeMethodQuery.order("createdAt", {
    ascending: true
  });
  if (jobMakeMethods.error) {
    logger.error("Failed to load jobMakeMethods", {
      error: jobMakeMethods.error
    });
    throw new Error("Failed to load job make methods");
  }
  if (jobMakeMethods.data.length === 0) {
    throw new Response("Not found", { status: 404 });
  }

  const makeMethodIds = jobMakeMethods.data.map((method) => method.id);
  const itemIds = pluckUnique(jobMakeMethods.data, (method) => method.itemId);
  const rootMethod = jobMakeMethods.data.find(
    (method) => method.parentMaterialId === null
  );

  const [
    company,
    companySettings,
    customer,
    methodTree,
    templateConfig,
    operations,
    items
  ] = await Promise.all([
    getCompany(client, companyId),
    getCompanySettings(client, companyId),
    client
      .from("customer")
      .select("*")
      .eq("id", job.data.customerId ?? "")
      .eq("companyId", companyId)
      .maybeSingle(),
    getJobMethodTree(client, jobId),
    getPrintedTemplate(
      client,
      { companyId, documentType: "jobTraveler", documentId: jobId },
      edit
    ),
    getJobOperationsByMethodIds(client, makeMethodIds, companyId),
    client
      .from("item")
      .select("*, modelUpload(thumbnailPath)")
      .in("id", itemIds)
      .eq("companyId", companyId)
  ]);
  if (company.error) {
    logger.error("Failed to load company", { error: company.error });
    throw new Error("Failed to load company");
  }
  if (companySettings.error) {
    logger.error("Failed to load company settings", {
      error: companySettings.error
    });
    throw new Error("Failed to load company settings");
  }
  if (operations.error) {
    logger.error("Failed to load operations", { error: operations.error });
    throw new Error("Failed to load job operations");
  }
  if (items.error) {
    logger.error("Failed to load items", { error: items.error });
    throw new Error("Failed to load the job's items");
  }
  // Without its template the traveler prints the default one, which leaves
  // out work instructions; say so rather than print it silently.
  if (customer.error) {
    logger.error("Failed to load the job's customer", {
      companyId,
      jobId,
      error: customer.error
    });
  }

  const settings = companySettings.data as {
    includeMaterialsOnTraveler?: boolean | null;
    includeOperationsOnTraveler?: boolean | null;
  } | null;
  // Opt-in: a materials (BOM) section. Opt-out (defaults on): the operations.
  const includeMaterials = settings?.includeMaterialsOnTraveler ?? false;
  const includeOperations = settings?.includeOperationsOnTraveler ?? true;

  const itemById = indexBy(items.data, (item) => item.id);
  const rootItem = rootMethod ? itemById.get(rootMethod.itemId ?? "") : null;

  // Only loaded when the materials section is on; the batch or serial number
  // belongs to the item the job makes.
  const [jobMaterials, trackedEntity] = await Promise.all([
    includeMaterials
      ? client
          .from("jobMaterial")
          .select(
            "id, jobMakeMethodId, description, quantity, unitOfMeasureCode, methodType, item(readableIdWithRevision)"
          )
          .in("jobMakeMethodId", makeMethodIds)
          .eq("companyId", companyId)
          .order("order", { ascending: true })
      : null,
    rootItem && ["Batch", "Serial"].includes(rootItem.itemTrackingType)
      ? getTrackedEntityByJobId(client, jobId)
      : null
  ]);
  if (jobMaterials?.error) {
    logger.error("Failed to load job materials", { error: jobMaterials.error });
    throw new Error("Failed to load job materials");
  }
  const batchNumber = trackedEntity?.data?.readableId ?? undefined;

  const jobNotes = job.data.notes as JSONContent | undefined;

  const bomIdMap = new Map<string, string>();
  if (!methodTree.error && methodTree.data?.length > 0) {
    const flatMethods = flattenTree(methodTree.data[0]);
    const bomIds = generateBomIds(flatMethods);
    flatMethods.forEach((node, index) => {
      bomIdMap.set(node.data.jobMaterialMakeMethodId, bomIds[index]);
    });
  }

  const operationsByMethod = groupBy(
    operations.data ?? [],
    (operation) => operation.jobMakeMethodId ?? ""
  );
  const materialsByMethod = groupBy(
    jobMaterials?.data ?? [],
    (material) => material.jobMakeMethodId ?? ""
  );

  const makeMethodsWithData = await Promise.all(
    jobMakeMethods.data.map(async (makeMethod) => {
      const item = itemById.get(makeMethod.itemId ?? "");
      if (!item) {
        logger.error("Failed to load item", { itemId: makeMethod.itemId });
        throw new Error(`Failed to load item for make method ${makeMethod.id}`);
      }

      const thumbnailPath =
        item.thumbnailPath ?? item.modelUpload?.thumbnailPath ?? null;
      const thumbnail = thumbnailPath
        ? await getBase64ImageFromSupabase(client, thumbnailPath)
        : null;

      const materials: JobTravelerMaterial[] = (
        materialsByMethod[makeMethod.id] ?? []
      ).map((material) => ({
        id: material.id,
        itemReadableId: material.item?.readableIdWithRevision,
        description: material.description,
        quantity: material.quantity,
        unitOfMeasureCode: material.unitOfMeasureCode,
        methodType: material.methodType
      }));

      return {
        makeMethod,
        operations: operationsByMethod[makeMethod.id] ?? [],
        item,
        thumbnail,
        batchNumber: makeMethod === rootMethod ? batchNumber : undefined,
        materials,
        bomId: bomIdMap.get(makeMethod.id)
      };
    })
  );

  const sections = await resolveSections(
    client,
    companyId,
    collectSectionIds(templateConfig)
  );
  await ensureFont(templateConfig.settings.fontFamily);

  // The page body reads the template's texts itself (JobTravelerPageContent);
  // these are the ones outside it. They read the same values as the page's body.
  const values = documentValues(templateConfig.settings.valueEdits);
  const varsOf = (data: (typeof makeMethodsWithData)[number]) =>
    values.document(
      buildJobTravelerVars({
        job: job.data,
        item: data.item,
        customer: customer.data,
        company: company.data as any,
        jobOperations: data.operations,
        batchNumber: data.batchNumber,
        methodRevision: data.makeMethod.version?.toString(),
        locale
      })
    );
  const chromeOf = (data: (typeof makeMethodsWithData)[number]) =>
    documentChrome({
      texts: jobTravelerTexts.document,
      template: templateConfig,
      vars: varsOf(data),
      sections
    });
  const [firstPage] = makeMethodsWithData;
  const documentTitle = firstPage ? chromeOf(firstPage).documentTitle : "";

  const styles = StyleSheet.create({
    body: {
      fontFamily: getSafeFontFamily(templateConfig.settings.fontFamily),
      padding: "20px 40px 50px 40px",
      color: "#000000",
      backgroundColor: "#FFFFFF"
    }
  });

  const stream = await renderToStream(
    <Document
      title={documentTitle}
      author="Carbon"
      subject={documentTitle}
      keywords="job traveler, manufacturing"
    >
      {makeMethodsWithData.map((data, index) => (
        <Page key={data.makeMethod.id} size="A4" style={styles.body}>
          <JobTravelerPageContent
            valueCollector={valueCollector}
            company={company.data as any}
            job={job.data}
            jobOperations={data.operations}
            customer={customer.data}
            item={data.item}
            batchNumber={data.batchNumber}
            bomId={data.bomId}
            locale={locale}
            notes={index === 0 ? jobNotes : undefined}
            thumbnail={data.thumbnail}
            includeMaterials={includeMaterials}
            includeOperations={includeOperations}
            materials={data.materials}
            methodRevision={data.makeMethod.version?.toString()}
            template={templateConfig}
            sections={sections}
          />
          <TravelerFooter
            chrome={chromeOf(data)}
            documentId={job.data.jobId}
            settings={templateConfig.settings}
          />
        </Page>
      ))}
    </Document>
  );

  const body: Buffer = await new Promise((resolve, reject) => {
    const buffers: Uint8Array[] = [];
    stream.on("data", (data) => {
      buffers.push(data);
    });
    stream.on("end", () => {
      resolve(Buffer.concat(buffers));
    });
    stream.on("error", reject);
  });

  return { body, fileName: `${company.data.name} - ${job.data.jobId}.pdf` };
}

/** The footer of one make method's page, when the template has one. */
function TravelerFooter({
  chrome,
  documentId,
  settings
}: {
  chrome: Pick<
    ReturnType<typeof documentChrome>,
    "showFooter" | "footerContent" | "footerText"
  >;
  documentId: string | null | undefined;
  settings: DocumentTemplate["settings"];
}) {
  if (!chrome.showFooter) return null;
  return (
    <Footer
      documentId={documentId}
      content={chrome.footerContent}
      showPageNumbers={settings.showPageNumbers}
      pageNumberFormat={settings.pageNumberFormat}
      showRegistrationLine={settings.showRegistrationLine}
      pageLabel={chrome.footerText.pageLabel}
      ofLabel={chrome.footerText.ofLabel}
    />
  );
}

/**
 * What the production record PDF prints from: a saved version, or the live
 * record (`selected` null). `jobId` is the job's row id, which keys its edit.
 */
export type ProductionRecordPrintSource = Pick<
  ProductionRecordPageData,
  "jobReadableId" | "record" | "selected" | "supersededBy"
> & { jobId: string };

// Ids, dates, units and figures take their own width; text shares the rest.
const PRODUCTION_RECORD_COLUMN_SIZES: Record<
  ProductionRecordColumnKey,
  ProductionRecordPrintColumn["size"]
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

const PRODUCTION_RECORD_TABLES: Record<
  ProductionRecordSection["csvSection"],
  ProductionRecordTableKey
> = {
  Materials: "materials",
  Steps: "steps",
  Scrap: "scrap",
  Output: "output",
  Purchases: "purchases"
};

/**
 * A job's production record PDF. The file route and the Edit document preview
 * both print through here. The live record and every version print the company
 * template with the job's one edit.
 */
export async function renderProductionRecordPdf(
  client: SupabaseClient<Database>,
  {
    companyId,
    source,
    locale,
    edit,
    valueCollector
  }: {
    companyId: string;
    source: ProductionRecordPrintSource;
    locale: string;
    /** Draft edits to preview; omitted, the saved ones are read. */
    edit?: DocumentEdit | null;
    valueCollector?: ValueCollector;
  }
): Promise<{ body: Buffer; fileName: string }> {
  const { jobId, jobReadableId, record, selected, supersededBy } = source;

  const [company, timeZone, template] = await Promise.all([
    getCompany(client, companyId),
    getCompanyTimeZone(client, companyId),
    getPrintedTemplate(
      client,
      { companyId, documentType: "productionRecord", documentId: jobId },
      edit
    )
  ]);
  if (company.error) {
    logger.error("Failed to load the production record PDF", {
      companyId,
      jobReadableId,
      error: company.error
    });
    throw new Error("The production record could not be printed");
  }

  const sections = await resolveSections(
    client,
    companyId,
    collectSectionIds(template)
  );
  await ensureFont(template.settings.fontFamily);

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

  const { job } = record;
  const identification: ProductionRecordPrint["identification"] = {
    company: record.company.name,
    address: record.company.address.join(", "),
    taxId: record.company.taxId ?? "",
    vatNumber: record.company.vatNumber ?? "",
    job: job.jobId,
    item: [job.item, job.itemName].filter(Boolean).join(" "),
    quantity:
      `${formatQuantity(job.quantity, locale)} ${job.unit ?? ""}`.trim(),
    location: job.location ?? "",
    startDate: job.startDate ?? "",
    endDate: job.endDate ?? "",
    durationDays: job.durationDays
  };
  const customFields = job.customFields.map((field) => ({
    name: field.name,
    value: field.value
  }));

  const tables = Object.fromEntries(
    productionRecordSections(record).map((section) => [
      PRODUCTION_RECORD_TABLES[section.csvSection],
      {
        columns: section.columns.map((column): ProductionRecordPrintColumn => ({
          key: column.key,
          size: PRODUCTION_RECORD_COLUMN_SIZES[column.key],
          align: column.format === "quantity" ? "right" : "left",
          holdsIds: column.format === "id"
        })),
        rows: section.rows.map((cells) =>
          section.columns.map((column, i) =>
            text(column.format, cells[i] ?? null)
          )
        )
      }
    ])
  ) as Record<ProductionRecordTableKey, ProductionRecordPrintTable>;

  const signOff: ProductionRecordPrint["signOff"] = {
    reviewed: {
      name: selected?.reviewedByName ?? "",
      date: day(selected?.reviewedAt)
    },
    confirmed: {
      name: selected?.confirmedByName ?? "",
      date: day(selected?.confirmedAt)
    }
  };

  const superseded: ProductionRecordPrint["superseded"] =
    selected?.status !== "Superseded"
      ? null
      : supersededBy
        ? {
            version: supersededBy.version,
            date: day(supersededBy.confirmedAt)
          }
        : { version: null, date: null };

  const footerDocumentId = !selected
    ? `${jobReadableId} · Live · Not confirmed ·`
    : selected.status === "Reviewed"
      ? `${jobReadableId} · v${selected.version} · Not confirmed ·`
      : selected.status === "Superseded"
        ? `${jobReadableId} · v${selected.version} · superseded${supersededBy ? ` by v${supersededBy.version}` : ""} ·`
        : `${jobReadableId} · v${selected.version} · locked ${day(selected.confirmedAt)} ·`;
  const fileVersion = selected ? `v${selected.version}` : "live";

  const stream = await renderToStream(
    <ProductionRecordPDF
      company={company.data as any}
      locale={locale}
      template={template}
      sections={sections}
      valueCollector={valueCollector}
      footerDocumentId={footerDocumentId}
      version={selected?.version ?? null}
      identification={identification}
      customFields={customFields}
      correctionReason={selected?.correctionReason ?? null}
      superseded={superseded}
      tables={tables}
      signOff={signOff}
    />
  );

  const body: Buffer = await new Promise((resolve, reject) => {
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
    body,
    fileName: `${jobReadableId} production record ${fileVersion}.pdf`
  };
}

/** How many traveler renders and file downloads a packet runs at once. */
const PACKET_CONCURRENCY = 4;

/**
 * One PDF for several jobs: for each make method of each job, its traveler
 * page, then the PDFs and images on its Files tabs (`planTravelerPacket`).
 * Jobs print in the order given. A file that can't be read or opened is left
 * out and logged, so one bad drawing doesn't stop the packet.
 *
 * @param client - The service role (`getTravelerPacketJobs` says why).
 * @param skip - Paths of files the user unticked.
 */
export async function renderTravelerPacketPdf(
  client: SupabaseClient<Database>,
  {
    companyId,
    jobIds,
    skip,
    locale
  }: {
    companyId: string;
    jobIds: string[];
    skip: string[];
    locale: string;
  }
): Promise<{ body: Uint8Array; fileName: string }> {
  const packet = await getTravelerPacketJobs(client, companyId, jobIds);
  if (packet.error || !packet.data) {
    logger.error("Failed to read the traveler packet's jobs", {
      companyId,
      error: packet.error
    });
    throw new Error("Failed to read the jobs and their files");
  }
  if (packet.data.length === 0) {
    throw new Response("Not found", { status: 404 });
  }

  const parts = planTravelerPacket(packet.data, new Set(skip));
  const loaded: (Uint8Array | null)[] = [];
  for (let start = 0; start < parts.length; start += PACKET_CONCURRENCY) {
    loaded.push(
      ...(await Promise.all(
        parts
          .slice(start, start + PACKET_CONCURRENCY)
          .map((part) => loadPacketPart(client, companyId, locale, part))
      ))
    );
  }

  const merged = await PDFDocument.create();
  for (const [index, part] of parts.entries()) {
    const bytes = loaded[index];
    if (!bytes) continue;
    try {
      if (part.kind === "file" && part.type !== "pdf") {
        await appendImagePage(merged, bytes, part.type);
      } else {
        const source = await PDFDocument.load(bytes);
        const pages = await merged.copyPages(source, source.getPageIndices());
        for (const page of pages) merged.addPage(page);
      }
    } catch (error) {
      logger.warning("Left a file out of a traveler packet", {
        companyId,
        path: part.kind === "file" ? part.path : null,
        error
      });
    }
  }

  const [first] = packet.data;
  return {
    body: await merged.save(),
    fileName:
      packet.data.length === 1 && first
        ? `${first.jobId} - Traveler.pdf`
        : `Travelers - ${packet.data.length} jobs.pdf`
  };
}

/** A packet part's PDF or image bytes; null for a file that can't be read. */
async function loadPacketPart(
  client: SupabaseClient<Database>,
  companyId: string,
  locale: string,
  part: TravelerPacketPart
): Promise<Uint8Array | null> {
  if (part.kind === "traveler") {
    const { body } = await renderJobTravelerPdf(client, {
      companyId,
      jobId: part.jobId,
      jobMakeMethodId: part.jobMakeMethodId ?? undefined,
      locale
    });
    return new Uint8Array(body);
  }
  const file = await storage(client).company(companyId).download(part.path);
  if (file.error || !file.data) {
    logger.warning("Failed to download a traveler packet file", {
      companyId,
      path: part.path,
      error: file.error
    });
    return null;
  }
  return new Uint8Array(await file.data.arrayBuffer());
}

/** Adds an image on its own A4 page, turned to its shape and scaled to fit. */
async function appendImagePage(
  merged: PDFDocument,
  bytes: Uint8Array,
  type: "png" | "jpg"
) {
  const image =
    type === "png"
      ? await merged.embedPng(bytes)
      : await merged.embedJpg(bytes);
  const [short, long] = PageSizes.A4;
  const [width, height] =
    image.width > image.height ? [long, short] : [short, long];
  const margin = 36;
  const scale = Math.min(
    (width - 2 * margin) / image.width,
    (height - 2 * margin) / image.height
  );
  const page = merged.addPage([width, height]);
  page.drawImage(image, {
    x: (width - image.width * scale) / 2,
    y: (height - image.height * scale) / 2,
    width: image.width * scale,
    height: image.height * scale
  });
}
