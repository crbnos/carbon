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
 * A file sent twice stays twice, and Ramp documents no replay window for the
 * idempotency key. So each file and bill pair (`pairId`) has a mapping, written
 * before the upload with the type it goes out as and completed with Ramp's
 * attachment id. An upload whose answer was lost is repeated as the same
 * request, and Ramp refuses a second INVOICE instead of keeping a copy.
 */

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { getFileExtension } from "@carbon/files";
import { type ExpressionBuilder, sql } from "kysely";
import { createMappingService } from "../../accounting/core/external-mapping";
import {
  buildRampIdempotencyKey,
  type RampAttachmentBill,
  RampAttachmentRefusedError,
  type RampAttachmentType,
  type RampClient,
  RampRateLimitError
} from "./client";
import { RAMP_PAYMENT_REQUEST_ENTITY } from "./payment-requests";

const RAMP = "ramp";

/** The mappings and the Sync Activity rows of files, by `pairId`. */
export const RAMP_ATTACHMENT_ENTITY = "attachment";

/** Ramp refused the file (`RampAttachmentRefusedError`): only a Retry sends it. */
export const RAMP_ATTACHMENT_REFUSED = "RAMP_ATTACHMENT_REFUSED";

type UnsentRampAttachment = {
  /** `<document id>:<mapped bill id>`. */
  pairId: string;
  path: string;
  name: string;
  requestId: string;
  mappedBillId: string;
  /** The type of an earlier upload whose answer was lost. */
  attemptedType: RampAttachmentType | null;
};

/** Ramp shows the INVOICE next to the bill, so it must be a page it can show. */
const INVOICE_EXTENSIONS = ["pdf", "png", "jpg", "jpeg"];

/** The first file Ramp can show is the bill's invoice; the rest support it. */
export function rampAttachmentType(
  name: string,
  hasInvoice: boolean
): RampAttachmentType {
  return !hasInvoice && INVOICE_EXTENSIONS.includes(getFileExtension(name))
    ? "INVOICE"
    : "FILE";
}

/** The mapped bill id stays the draft's after the bill is submitted. */
const PAIR_ID = sql<string>`d."id" || ':' || bill."externalId"`;

/**
 * Each file and Ramp bill pair that Ramp lacks, oldest file first.
 *
 * `floor` keeps a first run from sending a company's whole history: the file
 * or its bill must be that recent. A pair someone retried in Sync Activity is
 * selected at any age. One that Ramp refused or someone skipped is selected
 * only then.
 */
async function loadUnsentRampAttachments(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; floor: string }
): Promise<UnsentRampAttachment[]> {
  const activity = (eb: ExpressionBuilder<KyselyDatabase, never>) =>
    eb
      .selectFrom("accountingSyncOperation as op")
      .select("op.id")
      .where("op.companyId", "=", args.companyId)
      .where("op.integration", "=", RAMP)
      .where("op.entityType", "=", RAMP_ATTACHMENT_ENTITY)
      .where("op.entityId", "=", PAIR_ID);

  return (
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
      .select([
        PAIR_ID.as("pairId"),
        "d.path",
        "d.name",
        "r.id as requestId",
        sql<string>`bill."externalId"`.as("mappedBillId"),
        sql<RampAttachmentType | null>`a."metadata"->>'type'`.as(
          "attemptedType"
        )
      ])
      .where("bill.externalId", "is not", null)
      .where("a.externalId", "is", null)
      .where("d.companyId", "=", args.companyId)
      .where("d.active", "=", true)
      .where("d.sourceDocument", "=", "Purchase Invoice")
      .where("r.status", "in", ["Sent", "Paid"])
      .where((eb) =>
        eb.or([
          eb.exists(activity(eb as never).where("op.status", "=", "Pending")),
          eb.and([
            eb.or([
              eb("d.createdAt", ">=", args.floor),
              eb("bill.createdAt", ">=", args.floor)
            ]),
            eb.not(
              eb.exists(
                activity(eb as never).where((op) =>
                  op.or([
                    op("op.status", "=", "Skipped"),
                    op("op.errorCode", "=", RAMP_ATTACHMENT_REFUSED)
                  ])
                )
              )
            )
          ])
        ])
      )
      // Uploading a name again replaces the stored file and adds a row, so only
      // the newest row of a path stands for the bytes there now. That row may
      // belong to another record: an order and its invoices share one folder.
      // It may be in the trash too, which keeps the stored file.
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom("document as newer")
              .select("newer.id")
              .whereRef("newer.companyId", "=", "d.companyId")
              .whereRef("newer.path", "=", "d.path")
              .where(
                sql<boolean>`(newer."createdAt", newer."id") > (d."createdAt", d."id")`
              )
          )
        )
      )
      .orderBy("d.createdAt")
      .orderBy("d.id")
      .orderBy("r.requestNumber")
      .execute()
  );
}

type SentToBill = { hasInvoice: boolean; files: number };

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
      sql<number>`(count(*) filter (where ${type} = 'FILE'))::int`.as("files")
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

/** Each entry is a file and bill pair, by `pairId`. */
export type RampAttachmentPushResult = {
  sent: string[];
  /** Tried again on the next run. */
  failed: Array<{ id: string; message: string }>;
  /** Tried again only when someone retries them. */
  refused: Array<{ id: string; message: string }>;
  /** Ramp's rate limit stopped the run before it tried every pair. */
  stopped: boolean;
};

/**
 * Sends each file Ramp lacks. One file's failure does not stop the others; a
 * rate limit does, and leaves the rest to the next run.
 *
 * @param args.readFile - The stored file, or null when it was deleted. Deleting
 * a file leaves its document row, so a missing one is passed over.
 */
export async function pushRampAttachments(args: {
  db: Kysely<KyselyDatabase>;
  ramp: RampClient;
  companyId: string;
  userId: string;
  floor: string;
  readFile: (path: string) => Promise<Blob | null>;
}): Promise<RampAttachmentPushResult> {
  const { db, ramp, companyId } = args;
  const mapping = createMappingService(db, companyId);
  const bills = new Map<string, RampAttachmentBill | null>();
  // Pairs come by file, so a file for several bills is read once.
  let stored: { path: string; bytes: Blob | null } | undefined;
  const result: RampAttachmentPushResult = {
    sent: [],
    failed: [],
    refused: [],
    stopped: false
  };

  const unsent = await loadUnsentRampAttachments(db, args);
  const sentToBills = await loadSentToBills(db, {
    companyId,
    mappedBillIds: [...new Set(unsent.map((file) => file.mappedBillId))]
  });

  for (const file of unsent) {
    const sent = sentToBills.get(file.mappedBillId) ?? {
      hasInvoice: false,
      files: 0
    };
    sentToBills.set(file.mappedBillId, sent);
    try {
      let bill = bills.get(file.requestId);
      if (bill === undefined) {
        bill = await ramp.findBillForAttachment(file.requestId, sent);
        bills.set(file.requestId, bill);
      }
      // Someone discarded the draft in Ramp: there is nothing to attach to.
      if (!bill) continue;
      if (stored?.path !== file.path) {
        stored = { path: file.path, bytes: await args.readFile(file.path) };
      }
      if (!stored.bytes) continue;

      const type =
        file.attemptedType ?? rampAttachmentType(file.name, bill.hasInvoice);
      if (!file.attemptedType) {
        await recordAttempt(db, { ...args, pairId: file.pairId, type });
      }
      const attachment = await ramp.uploadBillAttachment(bill, {
        file: stored.bytes,
        name: file.name,
        type,
        idempotencyKey: buildRampIdempotencyKey({
          companyId,
          operation: "uploadBillAttachment",
          scope: file.pairId
        })
      });
      if (!attachment?.id) {
        throw new Error("Ramp did not return an attachment id");
      }
      if (type === "INVOICE") {
        bill.hasInvoice = true;
        sent.hasInvoice = true;
      } else {
        sent.files += 1;
      }
      await mapping.link(
        RAMP_ATTACHMENT_ENTITY,
        file.pairId,
        RAMP,
        attachment.id,
        { createdBy: args.userId, metadata: { type } }
      );
      result.sent.push(file.pairId);
    } catch (err) {
      if (err instanceof RampRateLimitError) {
        result.stopped = true;
        break;
      }
      // Ramp may have taken the file all the same, so its bill is read again.
      bills.delete(file.requestId);
      const failure = {
        id: file.pairId,
        message: `${file.name} did not reach its Ramp bill: ${err instanceof Error ? err.message : String(err)}`
      };
      if (err instanceof RampAttachmentRefusedError) {
        // A Retry picks the type afresh: the bill may have its invoice by then.
        await mapping.unlink(RAMP_ATTACHMENT_ENTITY, file.pairId, RAMP);
        result.refused.push(failure);
      } else {
        result.failed.push(failure);
      }
    }
  }
  return result;
}

/** Saves what is about to be sent: a mapping with no Ramp id yet. */
async function recordAttempt(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    pairId: string;
    type: RampAttachmentType;
  }
): Promise<void> {
  await db
    .insertInto("externalIntegrationMapping")
    .values({
      entityType: RAMP_ATTACHMENT_ENTITY,
      entityId: args.pairId,
      integration: RAMP,
      externalId: null,
      metadata: { type: args.type },
      companyId: args.companyId,
      createdBy: args.userId
    })
    .execute();
}
