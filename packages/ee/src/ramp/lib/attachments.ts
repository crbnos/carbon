// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/**
 * Files of Carbon's purchase invoices and purchase orders → attachments of
 * their records in Ramp: the bills, and the orders.
 *
 * Every Ramp bill comes from a payment request, so an invoice with two
 * requests has two bills and each gets the files. Ramp keeps an order's files
 * on the request behind the order. Selection is by what Ramp lacks, not by when
 * the document was released: a file added later goes out on the next run.
 *
 * Ramp's API cannot remove an attachment, takes one INVOICE per bill, and
 * replays no upload for a repeated key. So a wrong upload is permanent:
 *   1. Each file and record pair (`pairId`) has a mapping, written before the
 *      upload with the number of files the record had that could be this one,
 *      and completed with Ramp's attachment id.
 *   2. An upload with no clear answer ends the record's turn, so a record never
 *      has two of them. A later run settles it before it sends anything else:
 *      one such file more than before means Ramp took it.
 *   3. While the bill's invoice document waits, or after Ramp refused it, the
 *      files that were there with it go out as supporting files.
 */

import type { Database } from "@carbon/database";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { getFileExtension } from "@carbon/files";
import type { SupabaseClient } from "@supabase/supabase-js";
import { type RawBuilder, sql } from "kysely";
import { createMappingService } from "../../accounting/core/external-mapping";
import {
  SPEND_PUSHED_PURCHASE_ORDER_STATUSES,
  SPEND_SETTLED_PURCHASE_ORDER_STATUSES
} from "../../spend/gates";
import { buildSpendSyncConfig } from "../../spend/sync-config";
import { canSendRampOrderFiles } from "../scopes";
import {
  RAMP_REQUEST_ATTACHMENT_TYPE,
  type RampAttachmentBill,
  RampAttachmentRefusedError,
  type RampAttachmentType,
  RampApiError,
  type RampClient,
  RampRateLimitError
} from "./client";
import { type RampIntegrationMetadata, readRampSyncGate } from "./models";
import { resolveRampModeProfile } from "./modes";
import { RAMP_PAYMENT_REQUEST_ENTITY } from "./payment-requests";
import { RAMP_CARD_RECEIPT_ENTITY } from "./receipts";

const RAMP = "ramp";

/** The mappings and the Sync Activity rows of files, by `pairId`. */
export const RAMP_ATTACHMENT_ENTITY = "attachment";

/** Ramp refused the file (`RampAttachmentRefusedError`): only a Retry sends it. */
export const RAMP_ATTACHMENT_REFUSED = "RAMP_ATTACHMENT_REFUSED";

/**
 * How long a run starts new uploads. The load balancer ends a job's request
 * after 10 idle minutes (`sst.config.ts`), and Inngest then repeats the step
 * beside the one still uploading. This leaves room for one upload that hangs.
 */
const RUN_BUDGET_MS = 4 * 60_000;

/**
 * How long past the budget a run's first upload may start; no upload starts
 * later. With `RAMP_UPLOAD_TIMEOUT_MS`, every upload ends before the load
 * balancer does, so none runs beside the step Inngest repeats.
 */
const FIRST_UPLOAD_GRACE_MS = 2 * 60_000;

/** The documents whose files go to Ramp. */
export type RampAttachmentTarget = "Purchase Invoice" | "Purchase Order";

/**
 * Whose files go to Ramp: the company turned them on and pushes the records
 * they belong to. An order's also need scopes an older grant lacks.
 */
export function rampFileTargets(
  install: Pick<RampIntegrationMetadata, "syncMode" | "sync" | "grantedScopes">
): RampAttachmentTarget[] {
  const { bill, purchaseOrder } = buildSpendSyncConfig({
    ceiling: resolveRampModeProfile(install).outboundCeiling,
    toggles: {
      purchaseOrder: install.sync.pushPurchaseOrders,
      bill: install.sync.pushInvoices
    }
  }).entities;
  const targets: RampAttachmentTarget[] = [];
  if (install.sync.pushInvoiceFiles && bill.enabled) {
    targets.push("Purchase Invoice");
  }
  if (
    install.sync.pushPurchaseOrderFiles &&
    purchaseOrder.enabled &&
    canSendRampOrderFiles(install.grantedScopes)
  ) {
    targets.push("Purchase Order");
  }
  return targets;
}

/**
 * Whether the company's Ramp install sends the files of this kind of record,
 * read from the install alone.
 *
 * @param client - The service role: the person adding a file may not be
 * allowed to read the company's integrations.
 * @throws When the install cannot be read.
 */
export async function rampTakesFilesOf(
  client: SupabaseClient<Database>,
  companyId: string,
  sourceDocument: string | undefined
): Promise<boolean> {
  if (
    sourceDocument !== "Purchase Invoice" &&
    sourceDocument !== "Purchase Order"
  ) {
    return false;
  }
  const install = await client
    .from("companyIntegration")
    .select("metadata")
    .eq("id", RAMP)
    .eq("companyId", companyId)
    .eq("active", true)
    .maybeSingle();
  if (install.error) throw install.error;
  if (!install.data) return false;
  const granted = (install.data.metadata as { grantedScopes?: unknown } | null)
    ?.grantedScopes;
  return rampFileTargets({
    ...readRampSyncGate(install.data.metadata),
    grantedScopes: Array.isArray(granted)
      ? granted.filter((scope): scope is string => typeof scope === "string")
      : undefined
  }).includes(sourceDocument);
}

/** The type a file has in Ramp. */
type SentType = RampAttachmentType | typeof RAMP_REQUEST_ATTACHMENT_TYPE;

/** What a pair's mapping keeps of its upload. */
type Attempt = {
  type: SentType;
  /** The stored file and the age of its row, by which a copy is known. */
  path: string;
  addedAt: string;
  /** `RampRecord.countLike` before the upload; kept until it is settled. */
  billFiles?: number;
  refusedAt?: string;
};

type UnsentRampAttachment = {
  /** `<document id>:<mapped Ramp id>`. */
  pairId: string;
  documentId: string;
  path: string;
  name: string;
  /** The document's `createdAt`, as Postgres writes it. */
  addedAt: string;
  target: RampAttachmentTarget;
  /** The payment request of a bill, or the purchase order. */
  recordId: string;
  mappedId: string;
  attempt: Attempt | null;
  attemptIsRecent: boolean;
  /** Ramp refused the bill's invoice document after this file was added. */
  invoiceRefusedSince: boolean;
};

/** Ramp shows the INVOICE next to the bill, so it must be a page it can show. */
const INVOICE_EXTENSIONS = ["pdf", "png", "jpg", "jpeg"];

/** The first file Ramp can show is the bill's invoice; the rest support it. */
export function rampAttachmentType(
  name: string,
  invoiceIsTaken: boolean
): RampAttachmentType {
  return !invoiceIsTaken && INVOICE_EXTENSIONS.includes(getFileExtension(name))
    ? "INVOICE"
    : "FILE";
}

/** What Carbon attached to a bill or an order before. */
type Sent = {
  hasInvoice: boolean;
  /** The files that are not a bill's invoice. */
  files: number;
  /** Ramp's ids of them all. */
  ids: string[];
  isRecent: boolean;
};

/** Whether `updatedAt` is so recent that Ramp may not list the file yet. */
const isRecent = (updatedAt: RawBuilder<unknown>) =>
  sql<boolean>`coalesce(${updatedAt} > now() - interval '5 minutes', false)`;

/**
 * Whether the bill's one INVOICE is taken. Ramp's list decides, as someone may
 * have added or removed the document there, unless it can still lack a file
 * Carbon just sent. A draft's files have no types: one beyond Carbon's own
 * supporting files is taken for the invoice.
 */
export function billHasInvoice(
  bill: Pick<RampAttachmentBill, "files" | "hasInvoice">,
  sent: Omit<Sent, "ids">
): boolean {
  if (sent.isRecent && sent.hasInvoice) return true;
  if (bill.hasInvoice !== undefined) return bill.hasInvoice;
  return bill.files > 0 && (sent.hasInvoice || bill.files > sent.files);
}

/** The mapped bill id stays the draft's after the bill is submitted. */
const PAIR_ID = sql<string>`d."id" || ':' || m."externalId"`;

/**
 * Uploading a name again replaces the stored file and adds a row, so a newer
 * row of the path stands for the bytes there now. One in the trash does not,
 * unless it belongs to another record: an order and its invoices share one
 * folder, and the trash keeps the stored file.
 */
const IS_REPLACED = sql<boolean>`EXISTS (
  SELECT 1 FROM "document" newer
  WHERE newer."companyId" = d."companyId"
    AND newer."path" = d."path"
    AND (newer."createdAt", newer."id") > (d."createdAt", d."id")
    AND (
      newer."active"
      OR newer."sourceDocumentId" IS DISTINCT FROM d."sourceDocumentId"
    )
)`;

const PAIRS_OF_RECORD = sql`
  SELECT 1 FROM "externalIntegrationMapping" o
  WHERE o."companyId" = d."companyId"
    AND o."integration" = ${RAMP}
    AND o."entityType" = ${RAMP_ATTACHMENT_ENTITY}
    AND split_part(o."entityId", ':', 2) = m."externalId"`;

/** The bill has these bytes from a newer row, since trashed or deleted. */
const IS_SENT_AS_COPY = sql<boolean>`EXISTS (${PAIRS_OF_RECORD}
    AND o."externalId" IS NOT NULL
    AND o."metadata"->>'path' = d."path"
    AND (o."metadata"->>'addedAt')::timestamptz >= d."createdAt"
)`;

const INVOICE_REFUSED_SINCE = sql<boolean>`EXISTS (${PAIRS_OF_RECORD}
    AND o."externalId" IS NULL
    AND o."metadata"->>'type' = 'INVOICE'
    AND (o."metadata"->>'refusedAt')::timestamptz > d."createdAt"
)`;

/**
 * Released and not settled. An order reopened for a revision keeps its files
 * until it is released again, and Ramp archives a settled one, which then takes
 * no files.
 */
const ORDER_STATUSES = SPEND_PUSHED_PURCHASE_ORDER_STATUSES.filter(
  (status) => !SPEND_SETTLED_PURCHASE_ORDER_STATUSES.includes(status)
);

/** The records whose files go to Ramp, by the document the files are on. */
function rampAttachmentRecords(db: Kysely<KyselyDatabase>, companyId: string) {
  const requests = db
    .selectFrom("paymentRequest as r")
    .select([
      sql<RampAttachmentTarget>`'Purchase Invoice'`.as("target"),
      sql<string>`${RAMP_PAYMENT_REQUEST_ENTITY}::text`.as("entityType"),
      "r.id as recordId",
      "r.purchaseInvoiceId as documentId",
      "r.requestNumber as sequence"
    ])
    .where("r.companyId", "=", companyId)
    .where("r.status", "in", ["Sent", "Paid"]);
  const orders = db
    .selectFrom("purchaseOrder as o")
    .select([
      sql<RampAttachmentTarget>`'Purchase Order'`.as("target"),
      sql<string>`'purchaseOrder'`.as("entityType"),
      "o.id as recordId",
      "o.id as documentId",
      sql<number>`0`.as("sequence")
    ])
    .where("o.companyId", "=", companyId)
    .where("o.status", "in", ORDER_STATUSES);
  return requests.unionAll(orders);
}

/** Each file and Ramp record pair that Ramp lacks and Carbon could send. */
const sendablePairs = (db: Kysely<KyselyDatabase>, companyId: string) =>
  db
    .selectFrom("document as d")
    .innerJoin(rampAttachmentRecords(db, companyId).as("t"), (join) =>
      join
        .onRef("t.documentId", "=", "d.sourceDocumentId")
        .on(sql`d."sourceDocument"::text`, "=", sql.ref("t.target"))
    )
    .innerJoin("externalIntegrationMapping as m", (join) =>
      join
        .onRef("m.entityId", "=", "t.recordId")
        .onRef("m.entityType", "=", "t.entityType")
        .onRef("m.companyId", "=", "d.companyId")
        .on("m.integration", "=", RAMP)
    )
    .leftJoin("externalIntegrationMapping as a", (join) =>
      join
        .on("a.entityId", "=", PAIR_ID)
        .onRef("a.companyId", "=", "d.companyId")
        .on("a.integration", "=", RAMP)
        .on("a.entityType", "=", RAMP_ATTACHMENT_ENTITY)
    )
    .where("m.externalId", "is not", null)
    .where("a.externalId", "is", null)
    .where("d.companyId", "=", companyId)
    .where("d.active", "=", true)
    // A line's files (drawings, certificates) have the document's id too.
    .where(
      sql<boolean>`NOT starts_with(d."path", ${`${companyId}/supplier-interaction-line/`})`
    )
    // A card receipt came from Ramp, and Ramp cannot remove a copy sent back.
    .where(
      sql<boolean>`NOT EXISTS (
        SELECT 1 FROM "externalIntegrationMapping" r
        WHERE r."companyId" = d."companyId"
          AND r."integration" = ${RAMP}
          AND r."entityType" = ${RAMP_CARD_RECEIPT_ENTITY}
          AND r."entityId" = d."id"
      )`
    )
    .where(sql<boolean>`NOT ${IS_REPLACED}`)
    .where(sql<boolean>`NOT ${IS_SENT_AS_COPY}`);

/**
 * The pairs to send now, oldest file first.
 *
 * `floor` keeps a first run from sending a company's whole history: the file
 * or its record in Ramp must be that recent. A pair someone retried in Sync
 * Activity is selected at any age. One that Ramp refused or someone skipped is
 * selected only then. An order is as recent as its last push: a revision, or a
 * new order in place of one Ramp archived, brings the files that waited for it.
 */
async function loadUnsentRampAttachments(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    floor: string;
    targets: readonly RampAttachmentTarget[];
  },
  only?: Pick<UnsentRampAttachment, "documentId" | "recordId">
): Promise<UnsentRampAttachment[]> {
  const activity = sql`
    SELECT 1 FROM "accountingSyncOperation" op
    WHERE op."companyId" = d."companyId"
      AND op."integration" = ${RAMP}
      AND op."entityType" = ${RAMP_ATTACHMENT_ENTITY}
      AND op."entityId" = ${PAIR_ID}`;
  return sendablePairs(db, args.companyId)
    .select([
      PAIR_ID.as("pairId"),
      "d.id as documentId",
      "d.path",
      "d.name",
      sql<string>`d."createdAt"::text`.as("addedAt"),
      "t.target",
      "t.recordId",
      sql<string>`m."externalId"`.as("mappedId"),
      sql<Attempt | null>`a."metadata"`.as("attempt"),
      isRecent(sql`a."updatedAt"`).as("attemptIsRecent"),
      INVOICE_REFUSED_SINCE.as("invoiceRefusedSince")
    ])
    .where(
      sql<boolean>`(
        EXISTS (${activity} AND op."status" = 'Pending')
        OR (
          (
            d."createdAt" >= ${args.floor}
            OR m."createdAt" >= ${args.floor}
            OR (t."target" = 'Purchase Order' AND m."updatedAt" >= ${args.floor})
          )
          AND NOT EXISTS (${activity} AND (
            op."status" = 'Skipped' OR op."errorCode" = ${RAMP_ATTACHMENT_REFUSED}
          ))
        )
      )`
    )
    .where("t.target", "in", args.targets)
    .$if(only !== undefined, (query) =>
      query
        .where("d.id", "=", only!.documentId)
        .where("t.recordId", "=", only!.recordId)
    )
    .orderBy("d.createdAt")
    .orderBy("d.id")
    .orderBy("t.sequence")
    .execute();
}

/** What Carbon already attached to each of the records, by mapped Ramp id. */
async function loadSent(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; mappedIds: string[] }
): Promise<Map<string, Sent>> {
  if (args.mappedIds.length === 0) return new Map();
  const mappedId = sql<string>`split_part("entityId", ':', 2)`;
  const type = sql<string>`"metadata"->>'type'`;
  const rows = await db
    .selectFrom("externalIntegrationMapping")
    .select([
      mappedId.as("mappedId"),
      sql<boolean>`bool_or(${type} = 'INVOICE')`.as("hasInvoice"),
      sql<number>`(count(*) filter (where ${type} <> 'INVOICE'))::int`.as(
        "files"
      ),
      sql<string[]>`array_agg("externalId")`.as("ids"),
      isRecent(sql`max("updatedAt")`).as("isRecent")
    ])
    .where("companyId", "=", args.companyId)
    .where("integration", "=", RAMP)
    .where("entityType", "=", RAMP_ATTACHMENT_ENTITY)
    .where("externalId", "is not", null)
    .where(sql<boolean>`${mappedId} = any(${args.mappedIds}::text[])`)
    .groupBy(mappedId)
    .execute();
  return new Map(rows.map(({ mappedId, ...sent }) => [mappedId, sent]));
}

/**
 * The pairs in Sync Activity that Carbon can no longer send, or has sent: the
 * file was replaced, trashed or deleted, its payment request cancelled or its
 * order closed. One whose push is off stays: it goes out once that is on.
 */
async function loadSettledActivity(
  db: Kysely<KyselyDatabase>,
  companyId: string
): Promise<string[]> {
  const rows = await db
    .selectFrom("accountingSyncOperation as op")
    .select("op.entityId")
    .where("op.companyId", "=", companyId)
    .where("op.integration", "=", RAMP)
    .where("op.entityType", "=", RAMP_ATTACHMENT_ENTITY)
    .where("op.status", "in", ["Warning", "Pending", "Failed"])
    .where(({ exists, not }) =>
      not(
        exists(
          sendablePairs(db, companyId)
            .select("d.id")
            // By id too, so each row reads one document.
            .where(sql<boolean>`d."id" = split_part(op."entityId", ':', 1)`)
            .where(sql<boolean>`${PAIR_ID} = op."entityId"`)
        )
      )
    )
    .execute();
  return rows.map((row) => row.entityId);
}

/** A bill or an order in Ramp, ready to take files. */
type RampRecord = {
  /** How many files it has, of any type. */
  files: number;
  hasInvoice?: boolean;
  /**
   * How many of its files can be the one named `name`: one more than before an
   * upload means Ramp took it.
   */
  countLike: (name: string) => number;
  upload: (args: {
    file: Blob;
    name: string;
    type: SentType;
  }) => Promise<{ id?: string }>;
};

/** The record a file goes on, or null when Ramp no longer has it. */
async function openRecord(
  ramp: RampClient,
  { target, recordId, mappedId }: UnsentRampAttachment,
  sent: Sent
): Promise<RampRecord | null> {
  if (target === "Purchase Order") {
    const requestId = await ramp.findPurchaseOrderRequestId(mappedId);
    if (!requestId) return null;
    const attachments = await ramp.listRequestAttachments(requestId);
    return {
      files: attachments.length,
      // People add files to a request too, so only the name tells. Carbon's own
      // are left out: the list may lack one it just sent.
      countLike: (name) =>
        attachments.filter(
          ({ id, filename }) => filename === name && !sent.ids.includes(id)
        ).length,
      upload: (args) => ramp.uploadRequestAttachment(requestId, args)
    };
  }
  const bill = await ramp.findBillForAttachment(recordId);
  if (!bill) return null;
  const record: RampRecord = {
    files: bill.files,
    hasInvoice: bill.hasInvoice,
    // A draft's files have no names.
    countLike: () => record.files,
    upload: (args) =>
      ramp.uploadBillAttachment(bill, {
        ...args,
        type: args.type as RampAttachmentType
      })
  };
  return record;
}

const RAMP_RECORD_NAME: Record<RampAttachmentTarget, string> = {
  "Purchase Invoice": "bill",
  "Purchase Order": "purchase order"
};

/** Each entry is a file and Ramp record pair, by `pairId`. */
export type RampAttachmentPushResult = {
  sent: string[];
  /** Tried again on a later run. */
  failed: Array<{ id: string; message: string }>;
  /** Tried again only when someone retries them. */
  refused: Array<{ id: string; message: string }>;
  /** Pairs whose Sync Activity row has nothing left to say. */
  settled: string[];
  /** The run used up its time: start another for the rest. */
  more: boolean;
};

type Run = {
  /** Uploads started. */
  uploads: number;
  db: Kysely<KyselyDatabase>;
  ramp: RampClient;
  companyId: string;
  userId: string;
  /** The documents whose push is on; files of the others wait. */
  targets: readonly RampAttachmentTarget[];
  floor: string;
  readFile: (path: string) => Promise<Blob | null>;
  /** Whether the run may start another upload. */
  hasTime: () => boolean;
  result: RampAttachmentPushResult;
};

/**
 * Sends each file Ramp lacks. One file's failure does not stop the other
 * records; a rate limit does, and leaves the rest to the next run.
 *
 * @param args.readFile - The stored file, or null when it was deleted. Deleting
 * a file leaves its document row, so a missing one is passed over.
 * @param args.budgetMs - How long the run starts new work; it always opens one
 * record, and sends that record a file.
 */
export async function pushRampAttachments({
  budgetMs = RUN_BUDGET_MS,
  ...args
}: Omit<Run, "uploads" | "hasTime" | "result"> & {
  budgetMs?: number;
}): Promise<RampAttachmentPushResult> {
  const { db, companyId } = args;
  const startedAt = performance.now();
  const inBudget = (graceMs = 0) =>
    performance.now() - startedAt < budgetMs + graceMs;
  const run: Run = {
    ...args,
    uploads: 0,
    hasTime: () =>
      inBudget() || (run.uploads === 0 && inBudget(FIRST_UPLOAD_GRACE_MS)),
    result: { sent: [], failed: [], refused: [], settled: [], more: false }
  };

  const unsent = await loadUnsentRampAttachments(db, args);
  const records = Map.groupBy(unsent, (file) => file.mappedId);
  const sentByRecord = await loadSent(db, {
    companyId,
    mappedIds: [...records.keys()]
  });
  let opened = 0;
  for (const [mappedId, files] of records) {
    // Finding a record takes time too, also for one that gets no upload.
    if (opened > 0 && !inBudget()) {
      run.result.more = true;
      break;
    }
    opened += 1;
    const sent = sentByRecord.get(mappedId) ?? {
      hasInvoice: false,
      files: 0,
      ids: [],
      isRecent: false
    };
    if ((await sendToRecord(run, files, sent)) === "stop") break;
  }

  run.result.settled.push(...(await loadSettledActivity(db, companyId)));
  return run.result;
}

const failure = (file: UnsentRampAttachment, err: unknown) => ({
  id: file.pairId,
  message: `${file.name} did not reach its Ramp ${RAMP_RECORD_NAME[file.target]}: ${err instanceof Error ? err.message : String(err)}`
});

/** Sends one record its files. "stop" ends the run, "next" goes to the next one. */
async function sendToRecord(
  run: Run,
  files: UnsentRampAttachment[],
  sent: Sent
): Promise<"next" | "stop"> {
  const { db, ramp, result } = run;
  let record: RampRecord | null;
  try {
    record = await openRecord(ramp, files[0]!, sent);
  } catch (err) {
    if (err instanceof RampRateLimitError) return "stop";
    result.failed.push(...files.map((file) => failure(file, err)));
    return "next";
  }
  if (!record) {
    // Someone discarded the draft or archived the order in Ramp: there is nothing to attach to.
    result.settled.push(...files.map((file) => file.pairId));
    return "next";
  }

  if (sent.isRecent) {
    // Ramp may not list yet what an earlier run just sent.
    const sentFiles = sent.files + (sent.hasInvoice ? 1 : 0);
    record.files = Math.max(record.files, sentFiles);
  }
  const unsent = await settleUnanswered(run, record, files, sent);
  // Last, so a file that keeps failing holds up no other.
  const failedBefore = unsent.filter(
    (file) => file.attempt && !file.attempt.refusedAt
  );
  const others = unsent.filter((file) => !failedBefore.includes(file));
  let hasInvoice = billHasInvoice(record, sent);
  let invoiceWaits = failedBefore.some(
    (file) => file.attempt?.type === "INVOICE"
  );
  for (const file of [...others, ...failedBefore]) {
    if (!run.hasTime()) {
      result.more = true;
      return "stop";
    }
    const isTheInvoice = file.attempt?.type === "INVOICE";
    const type =
      file.target === "Purchase Order"
        ? RAMP_REQUEST_ATTACHMENT_TYPE
        : rampAttachmentType(
            file.name,
            hasInvoice ||
              (!isTheInvoice && (invoiceWaits || file.invoiceRefusedSince))
          );
    let bytes: Blob | null;
    try {
      bytes = await run.readFile(file.path);
      // Again, after the read: another record's upload may have replaced the
      // bytes since the run chose this file.
      const [current] = bytes
        ? await loadUnsentRampAttachments(db, run, file)
        : [];
      if (!bytes || !current) {
        result.settled.push(file.pairId);
        continue;
      }
      // The read can be slow: the time is checked again before the upload.
      if (!run.hasTime()) {
        result.more = true;
        return "stop";
      }
      await saveAttempt(run, file, {
        type,
        path: file.path,
        addedAt: file.addedAt,
        billFiles: record.countLike(file.name)
      });
    } catch (err) {
      invoiceWaits ||= type === "INVOICE";
      result.failed.push(failure(file, err));
      continue;
    }

    run.uploads += 1;
    try {
      const attachment = await record.upload({
        file: bytes,
        name: file.name,
        type
      });
      if (!attachment?.id) {
        throw new Error("Ramp did not return an attachment id");
      }
      await complete(run, file, type, attachment.id);
    } catch (err) {
      invoiceWaits ||= type === "INVOICE";
      if (err instanceof RampAttachmentRefusedError) {
        await markRefused(run, file);
        result.refused.push(failure(file, err));
        continue;
      }
      if (err instanceof RampRateLimitError) {
        await saveAttempt(run, file, file.attempt);
        return "stop";
      }
      result.failed.push(failure(file, err));
      if (err instanceof RampApiError && err.status < 500) {
        await saveAttempt(run, file, file.attempt);
        continue;
      }
      return "next";
    }
    result.sent.push(file.pairId);
    count(sent, type);
    record.files += 1;
    hasInvoice ||= type === "INVOICE";
  }
  return "next";
}

/**
 * Finds out what became of the record's upload that got no answer. Returns the
 * files to send now: none while Ramp may not list that upload yet.
 */
async function settleUnanswered(
  run: Run,
  record: RampRecord,
  files: UnsentRampAttachment[],
  sent: Sent
): Promise<UnsentRampAttachment[]> {
  const file = files.find((file) => file.attempt?.billFiles !== undefined);
  if (!file?.attempt) return files;
  const { billFiles = 0, ...attempt } = file.attempt;
  if (record.countLike(file.name) > billFiles) {
    // Ramp took it. Its id was in the answer Carbon never got.
    await complete(run, file, attempt.type, `unanswered:${file.pairId}`);
    count(sent, attempt.type);
    run.result.sent.push(file.pairId);
    return files.filter((other) => other !== file);
  }
  if (file.attemptIsRecent) return [];
  await saveAttempt(run, file, attempt);
  file.attempt = attempt;
  return files;
}

function count(sent: Sent, type: SentType) {
  sent.isRecent = true;
  if (type === "INVOICE") sent.hasInvoice = true;
  else sent.files += 1;
}

async function complete(
  run: Run,
  file: UnsentRampAttachment,
  type: SentType,
  attachmentId: string
): Promise<void> {
  const metadata: Attempt = { type, path: file.path, addedAt: file.addedAt };
  await createMappingService(run.db, run.companyId).link(
    RAMP_ATTACHMENT_ENTITY,
    file.pairId,
    RAMP,
    attachmentId,
    { createdBy: run.userId, metadata }
  );
}

/**
 * Saves an upload about to start: a mapping with no Ramp id yet. With the
 * attempt the file had before, or none, it takes back one Ramp did not take.
 * A mapping with Ramp's id stays as it is: another upload of the file landed.
 */
async function saveAttempt(
  run: Run,
  file: UnsentRampAttachment,
  attempt: Attempt | null
): Promise<void> {
  if (!attempt) {
    await run.db
      .deleteFrom("externalIntegrationMapping")
      .where("companyId", "=", run.companyId)
      .where("integration", "=", RAMP)
      .where("entityType", "=", RAMP_ATTACHMENT_ENTITY)
      .where("entityId", "=", file.pairId)
      .where("externalId", "is", null)
      .execute();
    return;
  }
  await run.db
    .insertInto("externalIntegrationMapping")
    .values({
      entityType: RAMP_ATTACHMENT_ENTITY,
      entityId: file.pairId,
      integration: RAMP,
      externalId: null,
      metadata: attempt,
      companyId: run.companyId,
      createdBy: run.userId
    })
    .onConflict((oc) =>
      oc
        .columns(["entityType", "entityId", "integration", "companyId"])
        .doUpdateSet({ metadata: attempt, updatedAt: sql<string>`now()` })
        .where("externalIntegrationMapping.externalId", "is", null)
    )
    .execute();
}

async function markRefused(
  run: Run,
  file: UnsentRampAttachment
): Promise<void> {
  await run.db
    .updateTable("externalIntegrationMapping")
    .set({
      metadata: sql`("metadata" - 'billFiles') || jsonb_build_object('refusedAt', now())`
    })
    .where("companyId", "=", run.companyId)
    .where("integration", "=", RAMP)
    .where("entityType", "=", RAMP_ATTACHMENT_ENTITY)
    .where("entityId", "=", file.pairId)
    .where("externalId", "is", null)
    .execute();
}
