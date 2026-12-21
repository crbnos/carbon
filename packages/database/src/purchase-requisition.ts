// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type ExpressionBuilder, type Kysely, sql } from "kysely";
import type { KyselyDatabase } from "./client.ts";
import { purchaseRequisitionStatus } from "./lifecycle/purchaseRequisition.ts";

type Lines =
  | { purchaseOrderLineIds: string[] }
  | { purchaseOrderIds: string[] };

type Write = {
  companyId: string;
  userId: string | null;
  /** When: `datetime.timestamp()` (`@carbon/utils`). */
  at: string;
} & Lines;

const isEmpty = (lines: Lines) =>
  ("purchaseOrderLineIds" in lines
    ? lines.purchaseOrderLineIds
    : lines.purchaseOrderIds
  ).length === 0;

/** The PO line ids `lines` names, as a value or a subquery. */
function lineIds(companyId: string, lines: Lines) {
  if ("purchaseOrderLineIds" in lines) return lines.purchaseOrderLineIds;
  return (eb: ExpressionBuilder<KyselyDatabase, "purchaseRequisition">) =>
    eb
      .selectFrom("purchaseOrderLine")
      .select("id")
      .where("purchaseOrderId", "in", lines.purchaseOrderIds)
      .where("companyId", "=", companyId);
}

/**
 * Puts the Ordered requisitions on the given PO lines back in the buyer queue:
 * Open, and no longer on the line. Returns the requisitions reopened.
 */
export async function reopenOrderedPurchaseRequisitions(
  tx: Kysely<KyselyDatabase>,
  args: Write
): Promise<string[]> {
  if (isEmpty(args)) return [];
  const reopened = await tx
    .updateTable("purchaseRequisition")
    .set({
      status: "Open",
      purchaseOrderLineId: null,
      updatedBy: args.userId,
      updatedAt: args.at
    })
    .where("companyId", "=", args.companyId)
    .where("status", "in", purchaseRequisitionStatus.from("Open"))
    .where("purchaseOrderLineId", "in", lineIds(args.companyId, args))
    .returning("id")
    .execute();
  return reopened.map((row) => row.id);
}

/**
 * Lets go of the requisitions on PO lines about to be deleted: an Ordered one
 * goes back to Open for the buyer queue, a Received one keeps its status. Call
 * it in the transaction that deletes the lines, after locking them and before
 * the delete: the line's foreign key refuses a delete that leaves a
 * requisition pointing at it. Returns the requisitions reopened.
 */
export async function releasePurchaseRequisitions(
  tx: Kysely<KyselyDatabase>,
  args: Write
): Promise<string[]> {
  if (isEmpty(args)) return [];
  const reopened = await reopenOrderedPurchaseRequisitions(tx, args);
  await tx
    .updateTable("purchaseRequisition")
    .set({
      purchaseOrderLineId: null,
      updatedBy: args.userId,
      updatedAt: args.at
    })
    .where("companyId", "=", args.companyId)
    .where("status", "=", "Received")
    .where("purchaseOrderLineId", "in", lineIds(args.companyId, args))
    .execute();
  return reopened;
}

/**
 * Moves the requisitions on the given PO lines to Received once what was asked
 * for came in: the requisition's quantity, all of the line, or something
 * before the line or its order was closed. Back to Ordered when that no longer
 * holds (a voided receipt, a reopened line, a raised quantity). Call it after
 * any write to the lines' quantities, received counters or order status: in
 * that write's transaction where there is one. Idempotent. Returns the
 * requisitions newly Received.
 */
export async function syncReceivedPurchaseRequisitions(
  tx: Kysely<KyselyDatabase>,
  args: Write
): Promise<{ id: string; purchaseOrderId: string }[]> {
  if (isEmpty(args)) return [];
  // The line counts in purchase units; the requisition in inventory units.
  const received = sql<boolean>`(pol."quantityReceived" > 0 AND (
    pol."receivedComplete"
    OR po."status" = 'Closed'
    OR pol."quantityReceived" >= pol."purchaseQuantity"
    OR pol."quantityReceived" * coalesce(pol."conversionFactor", 1) >= pr."quantity"
  ))`;
  const move = (to: "Received" | "Ordered") =>
    tx
      .updateTable("purchaseRequisition as pr")
      .from(["purchaseOrderLine as pol", "purchaseOrder as po"])
      .set({ status: to, updatedBy: args.userId, updatedAt: args.at })
      .whereRef("pol.id", "=", "pr.purchaseOrderLineId")
      .whereRef("po.id", "=", "pol.purchaseOrderId")
      .where("pr.companyId", "=", args.companyId)
      .where(
        "purchaseOrderLineIds" in args ? "pol.id" : "pol.purchaseOrderId",
        "in",
        "purchaseOrderLineIds" in args
          ? args.purchaseOrderLineIds
          : args.purchaseOrderIds
      )
      .where("pr.status", "in", purchaseRequisitionStatus.from(to))
      .where(to === "Received" ? received : sql<boolean>`NOT ${received}`)
      .returning(["pr.id", "pol.purchaseOrderId"]);
  // One connection: the two run in turn, on disjoint rows.
  const nowReceived = await move("Received").execute();
  await move("Ordered").execute();
  return nowReceived;
}
