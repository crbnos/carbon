// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import {
  type Kysely,
  type KyselyDatabase,
  withTransaction
} from "@carbon/database/client";
import {
  accountingSyncOperationStatus,
  MoveRefusedError
} from "@carbon/database/lifecycle";
import { datetime } from "@carbon/utils/datetime";
import type { JournalEntrySyncErrorCode } from "./posting";

const REMOTE_NOT_FOUND: JournalEntrySyncErrorCode = "REMOTE_NOT_FOUND";

/** What `recreateDeletedRemote` did, or why it changed nothing. */
export type RecreateRemoteOutcome =
  | "queued"
  /** The operation does not wait on a deleted record (any more). */
  | "not-waiting"
  /** The provider still has the record. */
  | "still-exists"
  /** Another sync of the record is waiting or running. */
  | "already-queued";

/**
 * Send a record again as a new one, after someone deleted it in the provider:
 * drop the link to the deleted record and queue the failed operation. The
 * create it leads to sends the same key on every attempt
 * (`replacementCreateKey`), so retrying it makes one record.
 *
 * @param isDeleted - Asks the provider whether the linked record is gone. It
 * must throw when it cannot tell: dropping the link of a record that is still
 * there makes a second one.
 * @throws MoveRefusedError when the operation could not move back to Pending;
 * the link stays.
 */
export async function recreateDeletedRemote(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    integration: string;
    operationId: string;
    userId: string;
    isDeleted: (entityType: string, externalId: string) => Promise<boolean>;
  }
): Promise<RecreateRemoteOutcome> {
  const { companyId, integration } = args;
  const waiting = await db
    .selectFrom("accountingSyncOperation as operation")
    .innerJoin("externalIntegrationMapping as link", (join) =>
      join
        .onRef("link.companyId", "=", "operation.companyId")
        .onRef("link.integration", "=", "operation.integration")
        .onRef("link.entityType", "=", "operation.entityType")
        .onRef("link.entityId", "=", "operation.entityId")
    )
    .select([
      "operation.entityType",
      "operation.entityId",
      "link.id as linkId",
      "link.externalId"
    ])
    .where("operation.id", "=", args.operationId)
    .where("operation.companyId", "=", companyId)
    .where("operation.integration", "=", integration)
    .where("operation.status", "=", "Failed")
    .where("operation.errorCode", "=", REMOTE_NOT_FOUND)
    .executeTakeFirst();
  if (!waiting?.externalId) return "not-waiting";
  const { entityType, entityId, linkId, externalId } = waiting;

  if (!(await args.isDeleted(entityType, externalId))) return "still-exists";

  return withTransaction(db, async (trx) => {
    // A second click waits here, then finds the operation queued.
    const operation = await trx
      .selectFrom("accountingSyncOperation")
      .select("id")
      .where("id", "=", args.operationId)
      .where("companyId", "=", companyId)
      .where("status", "=", "Failed")
      .where("errorCode", "=", REMOTE_NOT_FOUND)
      .forUpdate()
      .executeTakeFirst();
    if (!operation) return "not-waiting";

    const live = await trx
      .selectFrom("accountingSyncOperation")
      .select("id")
      .where("companyId", "=", companyId)
      .where("integration", "=", integration)
      .where("entityType", "=", entityType)
      .where("entityId", "=", entityId)
      .where("status", "in", accountingSyncOperationStatus.sets.live)
      .executeTakeFirst();
    if (live) return "already-queued";

    // Only the link that was checked: one made since names another record.
    const unlinked = await trx
      .deleteFrom("externalIntegrationMapping")
      .where("id", "=", linkId)
      .where("companyId", "=", companyId)
      .where("externalId", "=", externalId)
      .returning("id")
      .executeTakeFirst();
    if (!unlinked) return "not-waiting";

    const queued = await trx
      .updateTable("accountingSyncOperation")
      .set({
        status: "Pending",
        updatedBy: args.userId,
        updatedAt: datetime.timestamp()
      })
      .where("id", "=", args.operationId)
      .where("companyId", "=", companyId)
      .where("status", "in", accountingSyncOperationStatus.from("Pending"))
      .returning("id")
      .executeTakeFirst();
    // Throwing rolls the unlink back with it.
    if (!queued) {
      throw new MoveRefusedError(
        accountingSyncOperationStatus.refusal("Failed", "Pending")
      );
    }
    return "queued";
  });
}
