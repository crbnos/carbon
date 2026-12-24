// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { KyselyDatabase } from "@carbon/database/client";
import { purchaseRequisitionStatus } from "@carbon/database/lifecycle";
import { Result } from "@carbon/database/postgrest";
import { ConflictError, NotFoundError, RuleError } from "@carbon/errors";
import type { Kysely } from "kysely";
import { sql } from "kysely";

// `purchaseRequisition` is written only by the server (its policy is
// service-only), so these take the system's database handle and scope every
// statement to the company themselves.

const STANDING = purchaseRequisitionStatus.sets.standing;

/** Is a requisition already out for the request (to order, on order or received)? */
export async function hasOpenPurchaseRequisition(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; materialRequestId: string }
): Promise<boolean> {
  const open = await db
    .selectFrom("purchaseRequisition")
    .select("id")
    .where("materialRequestId", "=", args.materialRequestId)
    .where("companyId", "=", args.companyId)
    .where("status", "in", STANDING)
    .executeTakeFirst();
  return !!open;
}

/** The requisition out for the request, and whether this call made it. */
export type PurchaseRequested = { id: string; created: boolean };

/** Why a requisition cannot be made for the request; each message is shown to the feeder. */
export type PurchaseRequestRefusal = NotFoundError | RuleError | ConflictError;

/**
 * Asks purchasing for the part an open material request is waiting on: what
 * was asked for (one when no quantity was), needed today at the request's
 * location, for its job, with the part's preferred supplier.
 *
 * One statement, so nothing is read and then written on a stale answer: it
 * holds the request's row against a close until it commits. The unique index
 * on a request's standing requisition settles two feeders asking at once and
 * makes a retry safe: the loser inserts nothing and is told the requisition
 * that is already there.
 *
 * @throws When the database fails: the caller logs it.
 */
export async function requestPurchaseForMaterialRequest(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; userId: string; materialRequestId: string }
): Promise<Result<PurchaseRequested, PurchaseRequestRefusal>> {
  const { companyId, userId, materialRequestId } = args;
  const inserted = await db
    .insertInto("purchaseRequisition")
    .columns([
      "companyId",
      "locationId",
      "itemId",
      "quantity",
      "neededBy",
      "jobId",
      "note",
      "supplierId",
      "materialRequestId",
      "createdBy"
    ])
    .expression((eb) =>
      eb
        .selectFrom("materialRequest as mr")
        .innerJoin("location as l", (join) =>
          join
            .onRef("l.id", "=", "mr.locationId")
            .onRef("l.companyId", "=", "mr.companyId")
        )
        .innerJoin("company as c", "c.id", "mr.companyId")
        .leftJoin("jobOperation as jo", "jo.id", "mr.jobOperationId")
        .leftJoin("itemReplenishment as ir", (join) =>
          join
            .onRef("ir.itemId", "=", "mr.itemId")
            .onRef("ir.companyId", "=", "mr.companyId")
        )
        .select((s) => [
          "mr.companyId",
          "mr.locationId",
          // the where clause keeps only a request that names a part
          s.ref("mr.itemId").$notNull().as("itemId"),
          s.fn.coalesce("mr.quantity", sql.lit(1)).as("quantity"),
          // today on the site's calendar, not the server's
          sql<string>`(now() AT TIME ZONE coalesce(l."timezone", c."timezone", 'UTC'))::date`.as(
            "neededBy"
          ),
          "jo.jobId",
          "mr.note",
          "ir.preferredSupplierId",
          "mr.id as materialRequestId",
          s.val(userId).as("createdBy")
        ])
        .where("mr.id", "=", materialRequestId)
        .where("mr.companyId", "=", companyId)
        .where("mr.status", "=", "Open")
        .where("mr.itemId", "is not", null)
        // A delivery, dismissal or cancellation that lands meanwhile waits
        // for this, or this sees the request closed and inserts nothing.
        .forShare("mr")
    )
    // Only the one-standing-requisition index: any other conflict is an error.
    .onConflict((oc) =>
      oc
        .columns(["materialRequestId", "companyId"])
        .where("materialRequestId", "is not", null)
        .where("status", "in", STANDING)
        .doNothing()
    )
    .returning("id")
    .executeTakeFirst();
  if (inserted) return Result.ok({ id: inserted.id, created: true });

  // Nothing was inserted: the requisition is already out, or the request
  // cannot have one.
  const request = await db
    .selectFrom("materialRequest as mr")
    .leftJoin("purchaseRequisition as pr", (join) =>
      join
        .onRef("pr.materialRequestId", "=", "mr.id")
        .onRef("pr.companyId", "=", "mr.companyId")
        .on("pr.status", "in", STANDING)
    )
    .select(["mr.status", "mr.itemId", "pr.id as purchaseRequisitionId"])
    .where("mr.id", "=", materialRequestId)
    .where("mr.companyId", "=", companyId)
    .executeTakeFirst();
  if (!request) {
    return Result.err(
      new NotFoundError({ message: "Material request not found" })
    );
  }
  if (request.purchaseRequisitionId) {
    return Result.ok({ id: request.purchaseRequisitionId, created: false });
  }
  if (request.status !== "Open") {
    return Result.err(
      new RuleError({ message: "This request is already closed" })
    );
  }
  if (!request.itemId) {
    return Result.err(
      new RuleError({ message: "This request names no part to buy" })
    );
  }
  // The requisition that blocked the insert closed before it was read.
  return Result.err(
    new ConflictError({ message: "The request changed. Try again." })
  );
}
