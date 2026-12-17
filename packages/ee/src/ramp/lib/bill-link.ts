// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/**
 * A posted purchase invoice linked by hand to the Ramp bill it is.
 *
 * The bill sync never adopts a posted invoice by supplier and reference alone.
 * When a person entered the invoice in Carbon and the same bill arrives from
 * Ramp, the person names the pair here. The next sync finds the mapping,
 * checks supplier, currency, invoice number and total against Ramp, confirms
 * the bill without booking anything, and Ramp's payment then pays the invoice.
 * Nothing here calls Ramp.
 */

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { cancelUnsentPaymentRequests } from "@carbon/database/payment-requests";
import { sql } from "kysely";
import { createMappingService } from "../../accounting/core/external-mapping";
import { isPostedRampBill } from "./bill-identity";
import { readRampSyncGate } from "./models";
import { isRampInboundFamilyEnabled } from "./modes";

const RAMP = "ramp";
const BILL = "bill";

/**
 * The mapping metadata of a link made by hand. The bill sync replaces a
 * mapping's metadata when it accepts the pair (`stageOrResumeRampBill`), so
 * the marker is present only while Carbon has not told Ramp the bill synced.
 */
const HAND_LINK = { linkedByHand: true };

const isHandLink = (metadata: unknown) =>
  (metadata as { linkedByHand?: unknown } | null)?.linkedByHand === true;

/**
 * Whether a bill mapping is a hand link the bill sync has not accepted yet.
 * Nothing has compared that invoice with Ramp's bill, so Ramp's payment must
 * not settle it.
 */
export const isUnconfirmedRampBillLink = isHandLink;

/** Why Ramp's payment of an unconfirmed hand link is not applied. */
export const RAMP_BILL_LINK_UNCONFIRMED =
  "This bill was linked to an invoice by hand and the bill sync has not confirmed the link, so its payment is not applied. Ramp confirms a link only for a bill it has not yet synced: unlink the invoice and record the payment in Carbon.";

/** A rule the caller broke. The operation returns its message as it is. */
export class RampBillLinkRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RampBillLinkRefusal";
  }
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/**
 * The Ramp bill id in what a person pasted: the id itself, or a Ramp bill URL
 * (`…/bills/<id>`, `…/bills/edit/<id>`). Null when the text names no one bill.
 */
export function parseRampBillId(text: string): string | null {
  const inPath = text.match(new RegExp(`/bills/(?:[a-z-]+/)*(${UUID})`, "i"));
  const all = new Set(
    (text.match(new RegExp(UUID, "gi")) ?? []).map((id) => id.toLowerCase())
  );
  return inPath?.[1]?.toLowerCase() ?? (all.size === 1 ? [...all][0]! : null);
}

/** The lock the bill sync takes for one Ramp bill (`stageOrResumeRampBill`). */
const lockRampBill = (
  tx: Kysely<KyselyDatabase>,
  companyId: string,
  billId: string
) =>
  sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ramp:bill:${companyId}:${billId}`}, 0))`.execute(
    tx
  );

const lockInvoice = (
  tx: Kysely<KyselyDatabase>,
  companyId: string,
  invoiceId: string
) =>
  tx
    .selectFrom("purchaseInvoice")
    .select(["id", "invoiceId", "status"])
    .where("id", "=", invoiceId)
    .where("companyId", "=", companyId)
    .forUpdate()
    .executeTakeFirst();

/**
 * Link a posted purchase invoice to the Ramp bill it is.
 *
 * Safe to repeat: a pair that is already linked changes nothing.
 *
 * @param args.rampBill - The Ramp bill's id, or its URL in Ramp.
 * @returns The Ramp bill id, and whether this call made the link.
 * @throws RampBillLinkRefusal when Ramp does not pull bills for the company,
 * the invoice is not posted, or either side is already linked elsewhere.
 */
export async function linkRampBillToInvoice(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    invoiceId: string;
    rampBill: string;
  }
): Promise<{ billId: string; linked: boolean }> {
  const { companyId, invoiceId } = args;
  const billId = parseRampBillId(args.rampBill);
  if (!billId) {
    throw new RampBillLinkRefusal(
      "Enter the Ramp bill's link or its ID. Copy the link from the bill's page in Ramp."
    );
  }
  return db.transaction().execute(async (tx) => {
    // The sync's own order: the bill, then the invoice row.
    await lockRampBill(tx, companyId, billId);
    const invoice = await lockInvoice(tx, companyId, invoiceId);
    if (!invoice) throw new RampBillLinkRefusal("Purchase invoice not found");

    const ramp = await tx
      .selectFrom("companyIntegration")
      .select("metadata")
      .where("id", "=", RAMP)
      .where("companyId", "=", companyId)
      .where("active", "=", true)
      .executeTakeFirst();
    if (
      !ramp ||
      !isRampInboundFamilyEnabled("bills", readRampSyncGate(ramp.metadata))
    ) {
      throw new RampBillLinkRefusal(
        "Ramp does not send its bills to Carbon for this company"
      );
    }

    const mapping = createMappingService(tx, companyId);
    const linkedBillId = await mapping.getExternalId(BILL, invoice.id, RAMP);
    if (linkedBillId === billId) return { billId, linked: false };
    if (linkedBillId) {
      throw new RampBillLinkRefusal(
        `${invoice.invoiceId} is already linked to Ramp bill ${linkedBillId}`
      );
    }
    if (!isPostedRampBill(invoice.status)) {
      throw new RampBillLinkRefusal(
        `${invoice.invoiceId} is ${invoice.status}. Only a posted invoice can be linked to a Ramp bill.`
      );
    }
    const otherId = await mapping.getEntityId(RAMP, billId, BILL);
    if (otherId) {
      const other = await tx
        .selectFrom("purchaseInvoice")
        .select("invoiceId")
        .where("id", "=", otherId)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      if (other) {
        throw new RampBillLinkRefusal(
          `This Ramp bill is already linked to ${other.invoiceId}`
        );
      }
      // Only a Draft can be deleted: the mapping names a Draft that is gone,
      // which the sync also releases.
      await mapping.unlink(BILL, otherId, RAMP);
    }
    await mapping.link(BILL, invoice.id, RAMP, billId, {
      createdBy: args.userId,
      metadata: HAND_LINK
    });
    // Ramp has this invoice as a bill already. A request still unsent would
    // reach Ramp as a second bill for it.
    await cancelUnsentPaymentRequests(tx, {
      companyId,
      userId: args.userId,
      purchaseInvoiceId: invoice.id
    });
    return { billId, linked: true };
  });
}

/**
 * Remove a link made by hand, while the bill sync has not accepted it.
 *
 * A bill Carbon pushed, a bill the sync pulled and a hand link the sync has
 * confirmed to Ramp all stay: Ramp holds them as synced to this invoice. Safe
 * to repeat: an invoice with no link changes nothing.
 *
 * @returns Whether this call removed a link.
 * @throws RampBillLinkRefusal when the link may not be removed.
 */
export async function unlinkRampBillFromInvoice(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; invoiceId: string }
): Promise<{ unlinked: boolean }> {
  const { companyId, invoiceId } = args;
  // Read without a lock only to learn which bill to lock.
  const billId = await createMappingService(db, companyId).getExternalId(
    BILL,
    invoiceId,
    RAMP
  );
  if (!billId) return { unlinked: false };
  return db.transaction().execute(async (tx) => {
    await lockRampBill(tx, companyId, billId);
    await lockInvoice(tx, companyId, invoiceId);
    const mapping = createMappingService(tx, companyId);
    const link = await mapping.getByEntity(BILL, invoiceId, RAMP);
    if (!link) return { unlinked: false };
    if (link.externalId !== billId || !isHandLink(link.metadata)) {
      throw new RampBillLinkRefusal(
        "Only a link made by hand that the Ramp sync has not yet accepted can be removed"
      );
    }
    await mapping.unlink(BILL, invoiceId, RAMP);
    return { unlinked: true };
  });
}

/**
 * What a person may do about an invoice's Ramp bill link, in one read. The
 * link and unlink functions decide again under their locks.
 */
export async function getRampBillLinkOptions(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; invoiceId: string }
): Promise<{ canLink: boolean; canUnlink: boolean }> {
  const row = await db
    .selectFrom("purchaseInvoice as pi")
    .leftJoin("companyIntegration as ci", (join) =>
      join
        .onRef("ci.companyId", "=", "pi.companyId")
        .on("ci.id", "=", RAMP)
        .on("ci.active", "=", true)
    )
    .leftJoin("externalIntegrationMapping as m", (join) =>
      join
        .onRef("m.entityId", "=", "pi.id")
        .onRef("m.companyId", "=", "pi.companyId")
        .on("m.integration", "=", RAMP)
        .on("m.entityType", "=", BILL)
    )
    .select([
      "pi.status",
      "ci.id as rampId",
      "ci.metadata as rampMetadata",
      "m.id as linkId",
      "m.metadata as linkMetadata"
    ])
    .where("pi.id", "=", args.invoiceId)
    .where("pi.companyId", "=", args.companyId)
    .executeTakeFirst();
  if (!row) return { canLink: false, canUnlink: false };
  return {
    canLink:
      !row.linkId &&
      isPostedRampBill(row.status) &&
      !!row.rampId &&
      isRampInboundFamilyEnabled("bills", readRampSyncGate(row.rampMetadata)),
    canUnlink: !!row.linkId && isHandLink(row.linkMetadata)
  };
}
