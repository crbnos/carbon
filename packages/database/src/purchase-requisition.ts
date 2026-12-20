// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Kysely } from "kysely";
import type { KyselyDatabase } from "./client.ts";
import { purchaseRequisitionStatus } from "./lifecycle/purchaseRequisition.ts";

/**
 * Moves the Ordered requisitions on the given PO lines, or on every line of the
 * given orders, back to Open so the buyer queue gets them again. Call it in the
 * transaction that deletes those lines, before the delete: the line's foreign
 * key refuses a delete that leaves an Ordered requisition pointing at it.
 * Returns the requisitions reopened.
 */
export async function reopenOrderedPurchaseRequisitions(
  tx: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string | null;
    /** When it is reopened: `datetime.timestamp()` (`@carbon/utils`). */
    at: string;
  } & ({ purchaseOrderLineIds: string[] } | { purchaseOrderIds: string[] })
): Promise<string[]> {
  const ids =
    "purchaseOrderLineIds" in args
      ? args.purchaseOrderLineIds
      : args.purchaseOrderIds;
  if (ids.length === 0) return [];
  const rows = await tx
    .updateTable("purchaseRequisition")
    .set({
      status: "Open",
      purchaseOrderLineId: null,
      updatedBy: args.userId,
      updatedAt: args.at
    })
    .where("companyId", "=", args.companyId)
    .where("status", "in", purchaseRequisitionStatus.from("Open"))
    .where(
      "purchaseOrderLineId",
      "in",
      "purchaseOrderLineIds" in args
        ? ids
        : (eb) =>
            eb
              .selectFrom("purchaseOrderLine")
              .select("id")
              .where("purchaseOrderId", "in", ids)
              .where("companyId", "=", args.companyId)
    )
    .returning("id")
    .execute();
  return rows.map((row) => row.id);
}
