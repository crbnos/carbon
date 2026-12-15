// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/**
 * Files of a Carbon purchase invoice → attachments of its Ramp bills.
 *
 * Every Ramp bill comes from a payment request, so an invoice with two
 * requests has two bills and each gets the files. Selection is by what Ramp
 * lacks, not by when the invoice was posted: a file added after the bill was
 * sent goes out on the next run.
 *
 * Ramp's API cannot remove an attachment, takes one INVOICE per bill, and
 * documents no idempotency key for an upload. So a wrong upload is permanent:
 *   1. Each file and bill pair (`pairId`) has a mapping, written before the
 *      upload with the number of files the bill had, and completed with Ramp's
 *      attachment id.
 *   2. An upload with no clear answer ends the bill's turn, so a bill never has
 *      two of them. A later run settles it before it sends anything else: one
 *      file more on the bill than before means Ramp took it.
 *   3. While the bill's invoice document waits, or after Ramp refused it, the
 *      files that were there with it go out as supporting files.
 */

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { getFileExtension } from "@carbon/files";
import { type RawBuilder, sql } from "kysely";
import { createMappingService } from "../../accounting/core/external-mapping";
import {
  type RampAttachmentBill,
  RampAttachmentRefusedError,
  type RampAttachmentType,
  RampApiError,
  type RampClient,
  RampRateLimitError
} from "./client";
import { RAMP_PAYMENT_REQUEST_ENTITY } from "./payment-requests";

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

/** What a pair's mapping keeps of its upload. */
type Attempt = {
  type: RampAttachmentType;
  /** The stored file and the age of its row, by which a copy is known. */
  path: string;
  addedAt: string;
  /** How many files the bill had before the upload; kept until it is settled. */
  billFiles?: number;
  refusedAt?: string;
};

type UnsentRampAttachment = {
  /** `<document id>:<mapped bill id>`. */
  pairId: string;
  documentId: string;
  path: string;
  name: string;
  /** The document's `createdAt`, as Postgres writes it. */
  addedAt: string;
  requestId: string;
  mappedBillId: string;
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

/** What Carbon attached to a bill before. */
type SentToBill = {
  hasInvoice: boolean;
  /** The supporting files. */
  files: number;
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
  sent: SentToBill
): boolean {
  if (sent.isRecent && sent.hasInvoice) return true;
  if (bill.hasInvoice !== undefined) return bill.hasInvoice;
  return bill.files > 0 && (sent.hasInvoice || bill.files > sent.files);
}

/** The mapped bill id stays the draft's after the bill is submitted. */
const PAIR_ID = sql<string>`d."id" || ':' || bill."externalId"`;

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

const PAIRS_OF_BILL = sql`
  SELECT 1 FROM "externalIntegrationMapping" o
  WHERE o."companyId" = d."companyId"
    AND o."integration" = ${RAMP}
    AND o."entityType" = ${RAMP_ATTACHMENT_ENTITY}
    AND split_part(o."entityId", ':', 2) = bill."externalId"`;

/** The bill has these bytes from a newer row, since trashed or deleted. */
const IS_SENT_AS_COPY = sql<boolean>`EXISTS (${PAIRS_OF_BILL}
    AND o."externalId" IS NOT NULL
    AND o."metadata"->>'path' = d."path"
    AND (o."metadata"->>'addedAt')::timestamptz >= d."createdAt"
)`;

const INVOICE_REFUSED_SINCE = sql<boolean>`EXISTS (${PAIRS_OF_BILL}
    AND o."externalId" IS NULL
    AND o."metadata"->>'type' = 'INVOICE'
    AND (o."metadata"->>'refusedAt')::timestamptz > d."createdAt"
)`;

/** Each file and Ramp bill pair that Ramp lacks and Carbon could send. */
const sendablePairs = (db: Kysely<KyselyDatabase>, companyId: string) =>
  db
    .selectFrom("document as d")
    .innerJoin("paymentRequest as r", (join) =>
      join
        .onRef("r.purchaseInvoiceId", "=", "d.sourceDocumentId")
        .onRef("r.companyId", "=", "d.companyId")
    )
    .innerJoin("externalIntegrationMapping as bill", (join) =>
      join
        .onRef("bill.entityId", "=", "r.id")
        .onRef("bill.companyId", "=", "d.companyId")
        .on("bill.integration", "=", RAMP)
        .on("bill.entityType", "=", RAMP_PAYMENT_REQUEST_ENTITY)
    )
    .leftJoin("externalIntegrationMapping as a", (join) =>
      join
        .on("a.entityId", "=", PAIR_ID)
        .onRef("a.companyId", "=", "d.companyId")
        .on("a.integration", "=", RAMP)
        .on("a.entityType", "=", RAMP_ATTACHMENT_ENTITY)
    )
    .where("bill.externalId", "is not", null)
    .where("a.externalId", "is", null)
    .where("d.companyId", "=", companyId)
    .where("d.active", "=", true)
    .where("d.sourceDocument", "=", "Purchase Invoice")
    // A line's files (drawings, certificates) have the invoice's id too.
    .where(
      sql<boolean>`NOT starts_with(d."path", ${`${companyId}/supplier-interaction-line/`})`
    )
    .where("r.status", "in", ["Sent", "Paid"])
    .where(sql<boolean>`NOT ${IS_REPLACED}`)
    .where(sql<boolean>`NOT ${IS_SENT_AS_COPY}`);

/**
 * The pairs to send now, oldest file first.
 *
 * `floor` keeps a first run from sending a company's whole history: the file
 * or its bill must be that recent. A pair someone retried in Sync Activity is
 * selected at any age. One that Ramp refused or someone skipped is selected
 * only then.
 */
async function loadUnsentRampAttachments(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; floor: string },
  only?: Pick<UnsentRampAttachment, "documentId" | "requestId">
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
      "r.id as requestId",
      sql<string>`bill."externalId"`.as("mappedBillId"),
      sql<Attempt | null>`a."metadata"`.as("attempt"),
      isRecent(sql`a."updatedAt"`).as("attemptIsRecent"),
      INVOICE_REFUSED_SINCE.as("invoiceRefusedSince")
    ])
    .where(
      sql<boolean>`(
        EXISTS (${activity} AND op."status" = 'Pending')
        OR (
          (d."createdAt" >= ${args.floor} OR bill."createdAt" >= ${args.floor})
          AND NOT EXISTS (${activity} AND (
            op."status" = 'Skipped' OR op."errorCode" = ${RAMP_ATTACHMENT_REFUSED}
          ))
        )
      )`
    )
    .$if(only !== undefined, (query) =>
      query
        .where("d.id", "=", only!.documentId)
        .where("r.id", "=", only!.requestId)
    )
    .orderBy("d.createdAt")
    .orderBy("d.id")
    .orderBy("r.requestNumber")
    .execute();
}

/** What Carbon already attached to each of the bills, by mapped bill id. */
async function loadSentToBills(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; mappedBillIds: string[] }
): Promise<Map<string, SentToBill>> {
  if (args.mappedBillIds.length === 0) return new Map();
  const billId = sql<string>`split_part("entityId", ':', 2)`;
  const type = sql<string>`"metadata"->>'type'`;
  const rows = await db
    .selectFrom("externalIntegrationMapping")
    .select([
      billId.as("billId"),
      sql<boolean>`bool_or(${type} = 'INVOICE')`.as("hasInvoice"),
      sql<number>`(count(*) filter (where ${type} = 'FILE'))::int`.as("files"),
      isRecent(sql`max("updatedAt")`).as("isRecent")
    ])
    .where("companyId", "=", args.companyId)
    .where("integration", "=", RAMP)
    .where("entityType", "=", RAMP_ATTACHMENT_ENTITY)
    .where("externalId", "is not", null)
    .where(billId, "in", args.mappedBillIds)
    .groupBy(billId)
    .execute();
  return new Map(rows.map(({ billId, ...sent }) => [billId, sent]));
}

/**
 * The pairs in Sync Activity that Carbon can no longer send, or has sent: the
 * file was replaced, trashed or deleted, or its payment request cancelled.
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

/** Each entry is a file and bill pair, by `pairId`. */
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
  floor: string;
  readFile: (path: string) => Promise<Blob | null>;
  /** Whether the run may start another upload. It always may start one. */
  hasTime: () => boolean;
  result: RampAttachmentPushResult;
};

/**
 * Sends each file Ramp lacks. One file's failure does not stop the other
 * bills; a rate limit does, and leaves the rest to the next run.
 *
 * @param args.readFile - The stored file, or null when it was deleted. Deleting
 * a file leaves its document row, so a missing one is passed over.
 * @param args.budgetMs - How long the run starts new uploads; it always makes one.
 */
export async function pushRampAttachments({
  budgetMs = RUN_BUDGET_MS,
  ...args
}: Omit<Run, "uploads" | "hasTime" | "result"> & {
  budgetMs?: number;
}): Promise<RampAttachmentPushResult> {
  const { db, companyId } = args;
  const startedAt = performance.now();
  const run: Run = {
    ...args,
    uploads: 0,
    hasTime: () =>
      run.uploads === 0 || performance.now() - startedAt < budgetMs,
    result: { sent: [], failed: [], refused: [], settled: [], more: false }
  };

  const unsent = await loadUnsentRampAttachments(db, args);
  const bills = Map.groupBy(unsent, (file) => file.mappedBillId);
  const sentToBills = await loadSentToBills(db, {
    companyId,
    mappedBillIds: [...bills.keys()]
  });
  for (const [mappedBillId, files] of bills) {
    const sent = sentToBills.get(mappedBillId) ?? {
      hasInvoice: false,
      files: 0,
      isRecent: false
    };
    if ((await sendToBill(run, files, sent)) === "stop") break;
  }

  run.result.settled.push(...(await loadSettledActivity(db, companyId)));
  return run.result;
}

const failure = (file: UnsentRampAttachment, err: unknown) => ({
  id: file.pairId,
  message: `${file.name} did not reach its Ramp bill: ${err instanceof Error ? err.message : String(err)}`
});

/** Sends one bill its files. "stop" ends the run, "next" goes to the next bill. */
async function sendToBill(
  run: Run,
  files: UnsentRampAttachment[],
  sent: SentToBill
): Promise<"next" | "stop"> {
  const { db, ramp, result } = run;
  let bill: RampAttachmentBill | null;
  try {
    bill = await ramp.findBillForAttachment(files[0]!.requestId);
  } catch (err) {
    if (err instanceof RampRateLimitError) return "stop";
    result.failed.push(...files.map((file) => failure(file, err)));
    return "next";
  }
  if (!bill) {
    // Someone discarded the draft in Ramp: there is nothing to attach to.
    result.settled.push(...files.map((file) => file.pairId));
    return "next";
  }

  if (sent.isRecent) {
    // Ramp may not list yet what an earlier run just sent.
    const sentFiles = sent.files + (sent.hasInvoice ? 1 : 0);
    bill.files = Math.max(bill.files, sentFiles);
  }
  const unsent = await settleUnanswered(run, bill, files, sent);
  // Last, so a file that keeps failing holds up no other.
  const failedBefore = unsent.filter(
    (file) => file.attempt && !file.attempt.refusedAt
  );
  const others = unsent.filter((file) => !failedBefore.includes(file));
  let hasInvoice = billHasInvoice(bill, sent);
  let invoiceWaits = failedBefore.some(
    (file) => file.attempt?.type === "INVOICE"
  );
  for (const file of [...others, ...failedBefore]) {
    if (!run.hasTime()) {
      result.more = true;
      return "stop";
    }
    const isTheInvoice = file.attempt?.type === "INVOICE";
    const type = rampAttachmentType(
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
      await saveAttempt(run, file, {
        type,
        path: file.path,
        addedAt: file.addedAt,
        billFiles: bill.files
      });
    } catch (err) {
      invoiceWaits ||= type === "INVOICE";
      result.failed.push(failure(file, err));
      continue;
    }

    run.uploads += 1;
    try {
      const attachment = await ramp.uploadBillAttachment(bill, {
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
    bill.files += 1;
    hasInvoice ||= type === "INVOICE";
  }
  return "next";
}

/**
 * Finds out what became of the bill's upload that got no answer. Returns the
 * files to send now: none while Ramp may not list that upload yet.
 */
async function settleUnanswered(
  run: Run,
  bill: RampAttachmentBill,
  files: UnsentRampAttachment[],
  sent: SentToBill
): Promise<UnsentRampAttachment[]> {
  const file = files.find((file) => file.attempt?.billFiles !== undefined);
  if (!file?.attempt) return files;
  const { billFiles = 0, ...attempt } = file.attempt;
  if (bill.files > billFiles) {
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

function count(sent: SentToBill, type: RampAttachmentType) {
  sent.isRecent = true;
  if (type === "INVOICE") sent.hasInvoice = true;
  else sent.files += 1;
}

async function complete(
  run: Run,
  file: UnsentRampAttachment,
  type: RampAttachmentType,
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
 */
async function saveAttempt(
  run: Run,
  file: UnsentRampAttachment,
  attempt: Attempt | null
): Promise<void> {
  if (!attempt) {
    await createMappingService(run.db, run.companyId).unlink(
      RAMP_ATTACHMENT_ENTITY,
      file.pairId,
      RAMP
    );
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
    .execute();
}
