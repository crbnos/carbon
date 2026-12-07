// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Server-only. Kysely, because itemLedger is readable only with inventory or
// accounting view, and production users need the record.

import { createHash } from "node:crypto";
import { sql } from "kysely";
import type { Kysely, KyselyDatabase } from "./client";
import { toJson } from "./json";
import { round } from "./precision";
import {
  buildProductionRecord,
  canonicalJson,
  compareInstant,
  PRODUCTION_RECORD_FORMAT_VERSION,
  type ProductionRecordData,
  productionRecordFacts,
  type ProductionRecordStatus,
  type ProductionRecordV1,
  type RecordInstant
} from "./production-record";

/** How many merges back a consumed lot's receipts are looked for. */
const MERGE_ANCESTRY_DEPTH = 20;

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** The snapshot's integrity: changes with any name or date the record shows. */
export function hashProductionRecord(record: ProductionRecordV1): string {
  return sha256(canonicalJson(record));
}

/** What "the Job changed" compares: only the facts the Job owns, by id. */
export function hashProductionRecordFacts(data: ProductionRecordData): string {
  return sha256(canonicalJson(productionRecordFacts(data)));
}

export type LiveProductionRecord = {
  record: ProductionRecordV1;
  hash: string;
  factsHash: string;
};

/** Every snapshot write spreads these, so a snapshot never carries another format's version or hash. */
export function productionRecordSnapshotColumns(live: LiveProductionRecord) {
  return {
    formatVersion: PRODUCTION_RECORD_FORMAT_VERSION,
    snapshot: toJson(live.record),
    snapshotHash: live.hash,
    factsHash: live.factsHash
  };
}

export function productionRecordChanged(
  stored: { factsHash: string },
  live: { factsHash: string }
): boolean {
  return stored.factsHash !== live.factsHash;
}

/** The job's record as the current data builds it, with its hashes; null when the job is not the company's. */
export async function loadProductionRecord(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  jobId: string,
  options: { timeZone: string }
): Promise<LiveProductionRecord | null> {
  const data = await loadProductionRecordData(db, companyId, jobId);
  if (!data) return null;
  const record = buildProductionRecord(data, { timeZone: options.timeZone });
  return {
    record,
    hash: hashProductionRecord(record),
    factsHash: hashProductionRecordFacts(data)
  };
}

/** The caller picks the version and status under its own locks. */
export async function insertProductionRecordVersion(
  db: Kysely<KyselyDatabase>,
  row: {
    companyId: string;
    jobId: string;
    version: number;
    status: ProductionRecordStatus;
    live: LiveProductionRecord;
    correctionReason?: string | null;
    previousRecordId?: string | null;
    reviewedBy: string;
    reviewedAt: string;
    confirmedBy?: string;
    confirmedAt?: string;
    createdBy: string;
  }
): Promise<{ id: string }> {
  const { live, ...columns } = row;
  return db
    .insertInto("productionRecord")
    .values({ ...columns, ...productionRecordSnapshotColumns(live) })
    .returning(["id"])
    .executeTakeFirstOrThrow();
}

// Containment, so the GIN index on trackedActivity.attributes serves it.
function jobAttribute(jobId: string) {
  return sql<boolean>`ta.attributes @> jsonb_build_object('Job', ${jobId}::text)`;
}

function hasAttribute(attributes: unknown, key: string): boolean {
  return (
    attributes !== null &&
    typeof attributes === "object" &&
    !Array.isArray(attributes) &&
    key in attributes
  );
}

type ReadResults<T extends readonly (() => Promise<unknown>)[]> = {
  -readonly [K in keyof T]: T[K] extends () => Promise<infer R> ? R : never;
};

// Sequential: in parallel each read takes a pool connection, and inside a
// transaction one client cannot run two queries.
async function readAll<const T extends readonly (() => Promise<unknown>)[]>(
  reads: T
): Promise<ReadResults<T>> {
  const results: unknown[] = [];
  for (const read of reads) results.push(await read());
  return results as ReadResults<T>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Resolves user, customer and supplier values to names, only within this company.
async function loadJobCustomFields(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  stored: unknown
): Promise<ProductionRecordData["customFields"]> {
  if (!isRecord(stored) || Object.keys(stored).length === 0) return [];

  const definitions = await db
    .selectFrom("customField")
    .innerJoin(
      "attributeDataType",
      "attributeDataType.id",
      "customField.dataTypeId"
    )
    .select([
      "customField.id",
      "customField.name",
      "customField.sortOrder",
      "attributeDataType.isBoolean",
      "attributeDataType.isDate",
      "attributeDataType.isUser",
      "attributeDataType.isCustomer",
      "attributeDataType.isSupplier"
    ])
    .where("customField.companyId", "=", companyId)
    .where("customField.table", "=", "job")
    // A NULL `active` is an older row, active as the forms read it.
    .where((eb) =>
      eb.or([
        eb("customField.active", "is", null),
        eb("customField.active", "=", true)
      ])
    )
    .execute();

  const fields = definitions.flatMap((definition) => {
    const value = stored[definition.id];
    if (value === null || value === undefined || value === "") return [];
    return [{ definition, value }];
  });
  const idsOf = (pick: (d: (typeof definitions)[number]) => boolean) => [
    ...new Set(
      fields.flatMap(({ definition, value }) =>
        pick(definition) && typeof value === "string" ? [value] : []
      )
    )
  ];
  const userIds = idsOf((d) => d.isUser);
  const customerIds = idsOf((d) => d.isCustomer);
  const supplierIds = idsOf((d) => d.isSupplier);

  const [users, customers, suppliers] = await readAll([
    async () =>
      userIds.length === 0
        ? []
        : // "user" has no companyId: the employee row scopes it to the company.
          db
            .selectFrom("user")
            .innerJoin("employee", (join) =>
              join
                .onRef("employee.id", "=", "user.id")
                .on("employee.companyId", "=", companyId)
            )
            .select(["user.id", "user.fullName as name"])
            .where("user.id", "in", userIds)
            .execute(),
    async () =>
      customerIds.length === 0
        ? []
        : db
            .selectFrom("customer")
            .select(["id", "name"])
            .where("companyId", "=", companyId)
            .where("id", "in", customerIds)
            .execute(),
    async () =>
      supplierIds.length === 0
        ? []
        : db
            .selectFrom("supplier")
            .select(["id", "name"])
            .where("companyId", "=", companyId)
            .where("id", "in", supplierIds)
            .execute()
  ]);
  const names = (rows: { id: string; name: string | null }[]) =>
    new Map(rows.map((row) => [row.id, row.name]));
  const userNames = names(users);
  const customerNames = names(customers);
  const supplierNames = names(suppliers);

  return fields.map(({ definition, value }) => {
    const lookup = definition.isUser
      ? userNames
      : definition.isCustomer
        ? customerNames
        : definition.isSupplier
          ? supplierNames
          : null;
    return {
      name: definition.name,
      sortOrder: definition.sortOrder,
      value,
      isBoolean: definition.isBoolean,
      isDate: definition.isDate,
      recordName:
        lookup && typeof value === "string" ? (lookup.get(value) ?? null) : null
    };
  });
}

export async function loadProductionRecordData(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  jobId: string
): Promise<ProductionRecordData | null> {
  const job = await db
    .selectFrom("job")
    .leftJoin("item", (join) =>
      join
        .onRef("item.id", "=", "job.itemId")
        .onRef("item.companyId", "=", "job.companyId")
    )
    .leftJoin("location", (join) =>
      join
        .onRef("location.id", "=", "job.locationId")
        .onRef("location.companyId", "=", "job.companyId")
    )
    .select([
      "job.id",
      "job.jobId",
      "job.status",
      "job.quantity",
      "job.quantityComplete",
      "job.unitOfMeasureCode",
      "job.releasedDate",
      "job.completedDate",
      "job.customFields",
      "job.itemId",
      "item.readableIdWithRevision as itemReadableId",
      "item.name as itemName",
      "job.locationId",
      "location.name as locationName"
    ])
    .where("job.id", "=", jobId)
    .where("job.companyId", "=", companyId)
    .executeTakeFirst();
  if (!job) return null;
  const { customFields: storedFields, ...jobRow } = job;
  const jobData = { ...jobRow, customFieldValues: storedFields };

  const companyRead = () =>
    db
      .selectFrom("company")
      .select([
        "name",
        "addressLine1",
        "addressLine2",
        "city",
        "stateProvince",
        "postalCode",
        "countryCode",
        "taxId",
        "vatNumber"
      ])
      .where("id", "=", companyId)
      .executeTakeFirstOrThrow();

  const makeMethodsRead = () =>
    db
      .selectFrom("jobMakeMethod")
      .leftJoin("item", (join) =>
        join
          .onRef("item.id", "=", "jobMakeMethod.itemId")
          .onRef("item.companyId", "=", "jobMakeMethod.companyId")
      )
      .select([
        "jobMakeMethod.id",
        "jobMakeMethod.parentMaterialId",
        "jobMakeMethod.createdAt",
        "jobMakeMethod.itemId",
        "item.readableIdWithRevision as itemReadableId",
        "item.name as itemName",
        "item.unitOfMeasureCode as itemUnit"
      ])
      .where("jobMakeMethod.jobId", "=", jobId)
      .where("jobMakeMethod.companyId", "=", companyId)
      .execute();

  const operationsRead = () =>
    db
      .selectFrom("jobOperation")
      .leftJoin("process", (join) =>
        join
          .onRef("process.id", "=", "jobOperation.processId")
          .onRef("process.companyId", "=", "jobOperation.companyId")
      )
      .select([
        "jobOperation.id",
        "jobOperation.jobMakeMethodId",
        "jobOperation.order",
        "jobOperation.description",
        "jobOperation.processId",
        "process.name as processName"
      ])
      .where("jobOperation.jobId", "=", jobId)
      .where("jobOperation.companyId", "=", companyId)
      .execute();

  // "user" has no companyId, so the join is on the id alone.
  const eventsRead = () =>
    db
      .selectFrom("productionEvent")
      .innerJoin("jobOperation", (join) =>
        join
          .onRef("jobOperation.id", "=", "productionEvent.jobOperationId")
          .onRef("jobOperation.companyId", "=", "productionEvent.companyId")
      )
      .leftJoin("user", "user.id", "productionEvent.employeeId")
      .leftJoin("workCenter", (join) =>
        join
          .onRef("workCenter.id", "=", "productionEvent.workCenterId")
          .onRef("workCenter.companyId", "=", "productionEvent.companyId")
      )
      .select([
        "productionEvent.id",
        "productionEvent.jobOperationId",
        "productionEvent.startTime",
        "productionEvent.endTime",
        "productionEvent.employeeId",
        "user.fullName as employeeName",
        "productionEvent.workCenterId",
        "workCenter.name as workCenterName"
      ])
      .where("jobOperation.jobId", "=", jobId)
      .where("productionEvent.companyId", "=", companyId)
      .execute();

  const materialRowsRead = () =>
    db
      .selectFrom("jobMaterial")
      .leftJoin("item", (join) =>
        join
          .onRef("item.id", "=", "jobMaterial.itemId")
          .onRef("item.companyId", "=", "jobMaterial.companyId")
      )
      .select([
        "jobMaterial.id",
        "jobMaterial.itemId",
        "jobMaterial.substitutedFromItemId",
        "jobMaterial.jobOperationId",
        "jobMaterial.methodType",
        "jobMaterial.description",
        "jobMaterial.quantityIssued",
        "jobMaterial.unitOfMeasureCode",
        "item.readableIdWithRevision as itemReadableId",
        "item.name as itemName",
        "item.unitOfMeasureCode as itemUnit"
      ])
      .where("jobMaterial.jobId", "=", jobId)
      .where("jobMaterial.companyId", "=", companyId)
      .execute();

  // A pick can bring another item than its line names (a supersession swap),
  // and consumption follows the pick: those are the items the line drew.
  const picksRead = () =>
    db
      .selectFrom("pickingListLine")
      .select(["jobMaterialId", "itemId"])
      .where("jobId", "=", jobId)
      .where("companyId", "=", companyId)
      .where("quantityPicked", ">", 0)
      .execute();

  // Untracked stocked use, whatever the item's tracking type is now, netted
  // over the whole job: a movement's documentLineId is the step it was made
  // at, and a return is often made at another step.
  const ledgerRowsRead = () =>
    db
      .selectFrom("itemLedger")
      .innerJoin("item", (join) =>
        join
          .onRef("item.id", "=", "itemLedger.itemId")
          .onRef("item.companyId", "=", "itemLedger.companyId")
      )
      .select([
        "itemLedger.itemId",
        "itemLedger.quantity",
        "item.readableIdWithRevision as itemReadableId",
        "item.name as itemName",
        "item.unitOfMeasureCode as itemUnit"
      ])
      .where("itemLedger.companyId", "=", companyId)
      .where("itemLedger.documentType", "=", "Job Consumption")
      .where("itemLedger.documentId", "=", jobId)
      .where("itemLedger.trackedEntityId", "is", null)
      .execute();

  const consumedRead = () =>
    db
      .selectFrom("trackedActivity as ta")
      .innerJoin("trackedActivityInput as link", (join) =>
        join
          .onRef("link.trackedActivityId", "=", "ta.id")
          .onRef("link.companyId", "=", "ta.companyId")
      )
      .innerJoin("trackedEntity as te", (join) =>
        join
          .onRef("te.id", "=", "link.trackedEntityId")
          .onRef("te.companyId", "=", "link.companyId")
      )
      .leftJoin("item", (join) =>
        join
          .onRef("item.id", "=", "te.itemId")
          .onRef("item.companyId", "=", "te.companyId")
      )
      .leftJoin("receipt as r", (join) =>
        join
          .on((eb) =>
            eb(sql<string>`te.attributes->>'Receipt'`, "=", eb.ref("r.id"))
          )
          .onRef("r.companyId", "=", "te.companyId")
      )
      .select([
        sql<string | null>`ta.attributes->>'Job Material'`.as("jobMaterialId"),
        "link.trackedEntityId",
        "link.quantity",
        "te.itemId",
        "te.readableId as batch",
        "item.readableIdWithRevision as itemReadableId",
        "item.name as itemName",
        "item.unitOfMeasureCode as itemUnit",
        "r.id as receiptId",
        "r.receiptId as receiptReadableId",
        "r.sourceDocument as receiptSourceDocument",
        "r.sourceDocumentId as receiptSourceDocumentId",
        "r.sourceDocumentReadableId as receiptSourceDocumentReadableId"
      ])
      .where("ta.companyId", "=", companyId)
      .where("ta.type", "=", "Consume")
      .where(jobAttribute(jobId))
      .execute();

  // A give-back: the returned lot is the activity's output (traceability-model.md).
  const returnedRead = () =>
    db
      .selectFrom("trackedActivity as ta")
      .innerJoin("trackedActivityOutput as link", (join) =>
        join
          .onRef("link.trackedActivityId", "=", "ta.id")
          .onRef("link.companyId", "=", "ta.companyId")
      )
      .select([
        sql<string | null>`ta.attributes->>'Job Material'`.as("jobMaterialId"),
        "link.trackedEntityId",
        "link.quantity"
      ])
      .where("ta.companyId", "=", companyId)
      .where("ta.type", "=", "Unconsume")
      .where(jobAttribute(jobId))
      .execute();

  const operationScrapRead = () =>
    db
      .selectFrom("productionQuantity")
      .innerJoin("jobOperation", (join) =>
        join
          .onRef("jobOperation.id", "=", "productionQuantity.jobOperationId")
          .onRef("jobOperation.companyId", "=", "productionQuantity.companyId")
      )
      .leftJoin("scrapReason", (join) =>
        join
          .onRef("scrapReason.id", "=", "productionQuantity.scrapReasonId")
          .onRef("scrapReason.companyId", "=", "productionQuantity.companyId")
      )
      .select([
        "productionQuantity.id",
        "productionQuantity.jobOperationId",
        "productionQuantity.quantity",
        "productionQuantity.scrapReasonId",
        "scrapReason.name as reason",
        "productionQuantity.createdAt"
      ])
      .where("jobOperation.jobId", "=", jobId)
      .where("productionQuantity.companyId", "=", companyId)
      .where("productionQuantity.type", "=", "Scrap")
      .execute();

  // A partial scrap of a batch splits it, and the Scrap activity's input is the
  // split child. The activity names its jobMaterialScrap row ("Job Material
  // Scrap"), so its input is the lot or child this row scrapped.
  const materialScrapRowsRead = () =>
    db
      .selectFrom("jobMaterialScrap")
      .innerJoin("jobOperation", (join) =>
        join
          .onRef("jobOperation.id", "=", "jobMaterialScrap.jobOperationId")
          .onRef("jobOperation.companyId", "=", "jobMaterialScrap.companyId")
      )
      .leftJoin("item", (join) =>
        join
          .onRef("item.id", "=", "jobMaterialScrap.itemId")
          .onRef("item.companyId", "=", "jobMaterialScrap.companyId")
      )
      .leftJoin("scrapReason", (join) =>
        join
          .onRef("scrapReason.id", "=", "jobMaterialScrap.scrapReasonId")
          .onRef("scrapReason.companyId", "=", "jobMaterialScrap.companyId")
      )
      .leftJoin("trackedEntity", (join) =>
        join
          .onRef("trackedEntity.id", "=", "jobMaterialScrap.trackedEntityId")
          .onRef("trackedEntity.companyId", "=", "jobMaterialScrap.companyId")
      )
      .select((eb) => [
        "jobMaterialScrap.id",
        "jobMaterialScrap.jobOperationId",
        "jobMaterialScrap.quantity",
        "jobMaterialScrap.scrapReasonId",
        "scrapReason.name as reason",
        "jobMaterialScrap.createdAt",
        "jobMaterialScrap.trackedEntityId",
        "trackedEntity.readableId as batch",
        "jobMaterialScrap.itemId",
        "item.readableIdWithRevision as itemReadableId",
        "item.name as itemName",
        "item.unitOfMeasureCode as itemUnit",
        eb
          .selectFrom("trackedActivity as ta")
          .innerJoin("trackedActivityInput as link", (join) =>
            join
              .onRef("link.trackedActivityId", "=", "ta.id")
              .onRef("link.companyId", "=", "ta.companyId")
          )
          .select("link.trackedEntityId")
          .whereRef("ta.companyId", "=", "jobMaterialScrap.companyId")
          .where("ta.type", "=", "Scrap")
          .where(
            sql<string>`ta.attributes->>'Job Material Scrap'`,
            "=",
            eb.ref("jobMaterialScrap.id")
          )
          .orderBy("link.trackedEntityId")
          .limit(1)
          .as("scrappedEntityId")
      ])
      .where("jobOperation.jobId", "=", jobId)
      .where("jobMaterialScrap.companyId", "=", companyId)
      .execute();

  // Scrap activities of the job's used parts. scrapJobPart's own activity is
  // already its jobMaterialScrap row; only the MES scrap of a part
  // (scrapTrackedEntity) writes a "Job Make Method" attribute, so it alone is
  // added. jobOperationScrap's activity has no Job attribute.
  const scrapActivitiesRead = () =>
    db
      .selectFrom("trackedActivity as ta")
      .innerJoin("trackedActivityInput as link", (join) =>
        join
          .onRef("link.trackedActivityId", "=", "ta.id")
          .onRef("link.companyId", "=", "ta.companyId")
      )
      .innerJoin("trackedEntity as te", (join) =>
        join
          .onRef("te.id", "=", "link.trackedEntityId")
          .onRef("te.companyId", "=", "link.companyId")
      )
      .leftJoin("item", (join) =>
        join
          .onRef("item.id", "=", "te.itemId")
          .onRef("item.companyId", "=", "te.companyId")
      )
      .leftJoin("jobMaterial as jm", (join) =>
        join
          .on((eb) =>
            eb(
              sql<string>`ta.attributes->>'Job Material'`,
              "=",
              eb.ref("jm.id")
            )
          )
          .onRef("jm.companyId", "=", "ta.companyId")
      )
      .leftJoin("scrapReason as sr", (join) =>
        join
          .on((eb) =>
            eb(
              sql<string>`ta.attributes->>'Scrap Reason'`,
              "=",
              eb.ref("sr.id")
            )
          )
          .onRef("sr.companyId", "=", "ta.companyId")
      )
      .select([
        "ta.id",
        "ta.attributes",
        "ta.createdAt",
        "link.trackedEntityId",
        "jm.jobOperationId",
        "link.quantity",
        "sr.id as scrapReasonId",
        "sr.name as reason",
        "te.readableId as batch",
        "te.itemId",
        "item.readableIdWithRevision as itemReadableId",
        "item.name as itemName",
        "item.unitOfMeasureCode as itemUnit"
      ])
      .where("ta.companyId", "=", companyId)
      .where("ta.type", "=", "Scrap")
      .where(jobAttribute(jobId))
      .execute();

  const outputsRead = () =>
    db
      .selectFrom("itemLedger")
      .leftJoin("trackedEntity", (join) =>
        join
          .onRef("trackedEntity.id", "=", "itemLedger.trackedEntityId")
          .onRef("trackedEntity.companyId", "=", "itemLedger.companyId")
      )
      .leftJoin("storageUnit", (join) =>
        join
          .onRef("storageUnit.id", "=", "itemLedger.storageUnitId")
          .onRef("storageUnit.companyId", "=", "itemLedger.companyId")
      )
      .select((eb) => [
        "itemLedger.trackedEntityId",
        "trackedEntity.readableId as batch",
        "itemLedger.storageUnitId",
        "storageUnit.name as storageUnitName",
        eb.fn.sum<number>("itemLedger.quantity").as("quantity")
      ])
      .where("itemLedger.companyId", "=", companyId)
      .where("itemLedger.documentType", "=", "Job Receipt")
      .where("itemLedger.documentId", "=", jobId)
      .groupBy([
        "itemLedger.trackedEntityId",
        "trackedEntity.readableId",
        "itemLedger.storageUnitId",
        "storageUnit.name"
      ])
      .execute();

  const [
    customFields,
    company,
    makeMethods,
    operations,
    events,
    materialRows,
    picks,
    ledgerRows,
    consumedRows,
    returned,
    operationScrap,
    materialScrapRows,
    scrapActivities,
    outputs
  ] = await readAll([
    () => loadJobCustomFields(db, companyId, storedFields),
    companyRead,
    makeMethodsRead,
    operationsRead,
    eventsRead,
    materialRowsRead,
    picksRead,
    ledgerRowsRead,
    consumedRead,
    returnedRead,
    operationScrapRead,
    materialScrapRowsRead,
    scrapActivitiesRead,
    outputsRead
  ]);

  // A merged lot keeps only the attributes all its parents share, so a lot made
  // of two receipts has no Receipt of its own: walk "Merged From Entity IDs"
  // back to the lots that were received.
  const unreceivedLotIds = [
    ...new Set(
      consumedRows.flatMap((row) =>
        row.receiptId === null ? [row.trackedEntityId] : []
      )
    )
  ];
  const mergedReceipts =
    unreceivedLotIds.length === 0
      ? []
      : (
          await sql<ProductionRecordData["mergedReceipts"][number]>`
            WITH RECURSIVE ancestry ("rootId", "id", "depth") AS (
              SELECT te."id", parent."id", 1
              FROM "trackedEntity" te
              CROSS JOIN LATERAL jsonb_array_elements_text(
                te."attributes"->'Merged From Entity IDs'
              ) AS parent ("id")
              WHERE te."companyId" = ${companyId}
                AND te."id" = ANY(${unreceivedLotIds}::text[])
                AND jsonb_typeof(te."attributes"->'Merged From Entity IDs') = 'array'
              UNION
              SELECT a."rootId", parent."id", a."depth" + 1
              FROM ancestry a
              JOIN "trackedEntity" te
                ON te."id" = a."id" AND te."companyId" = ${companyId}
              CROSS JOIN LATERAL jsonb_array_elements_text(
                te."attributes"->'Merged From Entity IDs'
              ) AS parent ("id")
              WHERE a."depth" < ${MERGE_ANCESTRY_DEPTH}
                AND jsonb_typeof(te."attributes"->'Merged From Entity IDs') = 'array'
            )
            SELECT DISTINCT
              a."rootId" AS "trackedEntityId",
              r."id" AS "receiptId",
              r."receiptId" AS "receiptReadableId",
              r."sourceDocument" AS "receiptSourceDocument",
              r."sourceDocumentId" AS "receiptSourceDocumentId",
              r."sourceDocumentReadableId" AS "receiptSourceDocumentReadableId"
            FROM ancestry a
            JOIN "trackedEntity" te
              ON te."id" = a."id" AND te."companyId" = ${companyId}
            JOIN "receipt" r
              ON r."id" = te."attributes"->>'Receipt' AND r."companyId" = ${companyId}
          `.execute(db)
        ).rows;

  const materials = materialRows.map((m) => ({
    id: m.id,
    jobOperationId: m.jobOperationId,
    itemId: m.itemId,
    description: m.description,
    unitOfMeasureCode: m.unitOfMeasureCode
  }));

  const netByItem = new Map<
    string,
    { row: (typeof ledgerRows)[number]; sum: number }
  >();
  for (const row of ledgerRows) {
    const net = netByItem.get(row.itemId);
    if (net) net.sum += Number(row.quantity);
    else netByItem.set(row.itemId, { row, sum: Number(row.quantity) });
  }
  const ledgerUsage = [...netByItem.values()].flatMap(({ row, sum }) => {
    const used = round(-sum);
    if (used <= 0) return [];
    const lines = materialRows.filter(
      (m) => m.itemId === row.itemId || m.substitutedFromItemId === row.itemId
    );
    // One step only when every line of the item sits on the same operation.
    const operations = new Set(
      lines.flatMap((m) => (m.jobOperationId ? [m.jobOperationId] : []))
    );
    const ownLine =
      lines.length === 1 && lines[0]!.itemId === row.itemId
        ? lines[0]
        : undefined;
    return [
      {
        jobOperationId: operations.size === 1 ? [...operations][0]! : null,
        jobMaterialId: null,
        itemId: row.itemId,
        quantity: used,
        itemReadableId: row.itemReadableId,
        itemName: row.itemName,
        description: ownLine?.description ?? null,
        unit: row.itemUnit
      }
    ];
  });

  // A line counts by quantityIssued only when the job recorded no other use of
  // it: no lot or serial consumed for it, and no untracked ledger row of an item
  // it drew. That is a Non-Inventory line, whatever the item's type is now. A
  // Make to Order line is built in the job, never drawn.
  const usedItemIds = new Set<string>(ledgerRows.map((row) => row.itemId));
  const consumedLineIds = new Set<string>();
  for (const row of consumedRows) {
    if (row.itemId) usedItemIds.add(row.itemId);
    if (row.jobMaterialId) consumedLineIds.add(row.jobMaterialId);
  }
  const pickedItemIds = new Map<string, string[]>();
  for (const pick of picks) {
    const items = pickedItemIds.get(pick.jobMaterialId) ?? [];
    items.push(pick.itemId);
    pickedItemIds.set(pick.jobMaterialId, items);
  }
  const drewTrackedOrLedgerStock = (m: (typeof materialRows)[number]) =>
    consumedLineIds.has(m.id) ||
    [m.itemId, m.substitutedFromItemId, ...(pickedItemIds.get(m.id) ?? [])]
      .filter((id): id is string => id !== null)
      .some((id) => usedItemIds.has(id));
  const issuedUsage = materialRows
    .filter(
      (m) =>
        m.methodType !== "Make to Order" &&
        Number(m.quantityIssued ?? 0) > 0 &&
        !drewTrackedOrLedgerStock(m)
    )
    .map((m) => ({
      jobOperationId: m.jobOperationId,
      jobMaterialId: m.id,
      itemId: m.itemId,
      quantity: m.quantityIssued ?? 0,
      itemReadableId: m.itemReadableId,
      itemName: m.itemName,
      description: m.description,
      unit: m.unitOfMeasureCode ?? m.itemUnit
    }));

  const materialScrap = materialScrapRows.map(
    ({ scrappedEntityId, ...row }) => ({
      ...row,
      trackedEntityId: scrappedEntityId ?? row.trackedEntityId
    })
  );
  const shopFloorScrap = scrapActivities
    .filter(({ attributes }) => hasAttribute(attributes, "Job Make Method"))
    .map(({ attributes: _, ...row }) => row);

  // Unscrap (postInventoryAdjustment) leaves the scrap rows as they are and
  // writes an Unscrap activity whose output is the unit, with no Job attribute.
  // A scrap that a later Unscrap of its unit reversed is not scrap.
  const scrappedEntityIds = [
    ...new Set(
      [...materialScrap, ...shopFloorScrap].flatMap((row) =>
        row.trackedEntityId ? [row.trackedEntityId] : []
      )
    )
  ];
  const unscraps =
    scrappedEntityIds.length === 0
      ? []
      : await db
          .selectFrom("trackedActivity as ta")
          .innerJoin("trackedActivityOutput as link", (join) =>
            join
              .onRef("link.trackedActivityId", "=", "ta.id")
              .onRef("link.companyId", "=", "ta.companyId")
          )
          .select(["link.trackedEntityId", "ta.createdAt"])
          .where("ta.companyId", "=", companyId)
          .where("ta.type", "=", "Unscrap")
          .where("link.trackedEntityId", "in", scrappedEntityIds)
          .execute();
  const stillScrapped = (row: {
    trackedEntityId: string | null;
    createdAt: RecordInstant;
  }) =>
    !unscraps.some(
      (unscrap) =>
        unscrap.trackedEntityId === row.trackedEntityId &&
        compareInstant(unscrap.createdAt, row.createdAt) > 0
    );
  return {
    company,
    job: jobData,
    customFields,
    makeMethods,
    operations,
    events,
    materials,
    consumed: consumedRows.map(({ itemId: _, ...row }) => row),
    mergedReceipts,
    returned,
    untrackedConsumption: [...ledgerUsage, ...issuedUsage],
    operationScrap,
    materialScrap: [...materialScrap, ...shopFloorScrap].filter(stillScrapped),
    outputs
  };
}
