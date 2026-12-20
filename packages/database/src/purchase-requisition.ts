// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type ExpressionBuilder, type Kysely, sql } from "kysely";
import type { KyselyDatabase } from "./client.ts";
import { purchaseRequisitionStatus } from "./lifecycle/purchaseRequisition.ts";

type Lines =
  | { purchaseOrderLineIds: string[] }
  | { purchaseOrderIds: string[] };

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
 * Lets go of the requisitions on PO lines about to be deleted: an Ordered one
 * goes back to Open for the buyer queue, a Received one keeps its status. Call
 * it in the transaction that deletes the lines, before the delete: the line's
 * foreign key refuses a delete that leaves a requisition pointing at it.
 * Returns the requisitions reopened.
 */
export async function releasePurchaseRequisitions(
  tx: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string | null;
    /** When: `datetime.timestamp()` (`@carbon/utils`). */
    at: string;
  } & Lines
): Promise<string[]> {
  const ids =
    "purchaseOrderLineIds" in args
      ? args.purchaseOrderLineIds
      : args.purchaseOrderIds;
  if (ids.length === 0) return [];
  const stamp = { updatedBy: args.userId, updatedAt: args.at };
  const reopened = await tx
    .updateTable("purchaseRequisition")
    .set({ status: "Open", purchaseOrderLineId: null, ...stamp })
    .where("companyId", "=", args.companyId)
    .where("status", "in", purchaseRequisitionStatus.from("Open"))
    .where("purchaseOrderLineId", "in", lineIds(args.companyId, args))
    .returning("id")
    .execute();
  await tx
    .updateTable("purchaseRequisition")
    .set({ purchaseOrderLineId: null, ...stamp })
    .where("companyId", "=", args.companyId)
    .where("status", "=", "Received")
    .where("purchaseOrderLineId", "in", lineIds(args.companyId, args))
    .execute();
  return reopened.map((row) => row.id);
}

/**
 * Moves the requisitions on the given PO lines to Received when their line is
 * received (something came in, and all of it or the line was closed short),
 * and back to Ordered when it no longer is (a voided receipt, a reopened
 * line). Call it in the transaction that writes the lines' received counters,
 * after the write. Idempotent. Returns the requisitions newly Received.
 */
export async function syncReceivedPurchaseRequisitions(
  tx: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string | null;
    /** When: `datetime.timestamp()` (`@carbon/utils`). */
    at: string;
    purchaseOrderLineIds: string[];
  }
): Promise<{ id: string; purchaseOrderId: string }[]> {
  if (args.purchaseOrderLineIds.length === 0) return [];
  const received = sql<boolean>`(pol."quantityReceived" > 0 AND (pol."receivedComplete" OR pol."quantityReceived" >= pol."purchaseQuantity"))`;
  const move = (to: "Received" | "Ordered") =>
    tx
      .updateTable("purchaseRequisition as pr")
      .from("purchaseOrderLine as pol")
      .set({ status: to, updatedBy: args.userId, updatedAt: args.at })
      .whereRef("pol.id", "=", "pr.purchaseOrderLineId")
      .where("pr.companyId", "=", args.companyId)
      .where("pr.purchaseOrderLineId", "in", args.purchaseOrderLineIds)
      .where("pr.status", "in", purchaseRequisitionStatus.from(to))
      .where(to === "Received" ? received : sql<boolean>`NOT ${received}`)
      .returning(["pr.id", "pol.purchaseOrderId"]);
  // One connection: the two run in turn, on disjoint rows.
  const nowReceived = await move("Received").execute();
  await move("Ordered").execute();
  return nowReceived;
}
