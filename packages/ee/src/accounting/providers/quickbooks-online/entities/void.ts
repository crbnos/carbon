// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { KyselyDatabase } from "@carbon/database/client";
import type { Kysely } from "kysely";
import { createMappingService } from "../../../core/external-mapping";
import {
  JournalEntrySyncError,
  type JournalEntrySyncFailure,
  providerAuthFailure
} from "../../../core/posting";
import {
  BaseEntitySyncer,
  type BatchSyncResult,
  type SyncResult,
  stopsBatch,
  toSyncResultError
} from "../../../core/types";
import { withTriggersDisabled } from "../../../core/utils";
import {
  isQboValidationFault,
  type QboProvider,
  type QboRemovableTransaction
} from "../provider";
import type { QboWriteOmit } from "./shared";

/** The documents Carbon voids in QuickBooks, and where each is read. */
const VOIDABLE = {
  invoice: { table: "salesInvoice", label: "invoice" },
  bill: { table: "purchaseInvoice", label: "bill" },
  creditMemo: { table: "memo", label: "credit memo" },
  supplierCredit: { table: "memo", label: "supplier credit" }
} as const;

export type QboVoidableEntity = keyof typeof VOIDABLE;

/**
 * Voids or deletes in QuickBooks the documents Carbon voided after they
 * synced, and marks the link `voided` so the reconciler stops asking. A
 * document QuickBooks refuses to remove parks REMOTE_VOID_REFUSED with its
 * reason, so the void is never silent. Returns the results and the ids that
 * still take the normal push.
 */
export async function pushQboVoids(args: {
  database: Kysely<KyselyDatabase>;
  companyId: string;
  providerId: string;
  entityType: QboVoidableEntity;
  entityIds: string[];
  removeRemote: (remoteId: string) => Promise<void>;
}): Promise<{ results: SyncResult[]; remaining: string[] }> {
  if (args.entityIds.length === 0) return { results: [], remaining: [] };
  const { table, label } = VOIDABLE[args.entityType];

  const voided =
    table === "memo"
      ? await args.database
          .selectFrom("memo")
          .select(["id", "memoId as number"])
          .where("companyId", "=", args.companyId)
          .where("id", "in", args.entityIds)
          .where("status", "=", "Voided")
          .execute()
      : await args.database
          .selectFrom(table)
          .select(["id", "invoiceId as number"])
          .where("companyId", "=", args.companyId)
          .where("id", "in", args.entityIds)
          .where("status", "=", "Voided")
          .execute();
  if (voided.length === 0) return { results: [], remaining: args.entityIds };

  const mappings = await createMappingService(
    args.database,
    args.companyId
  ).getByEntities(
    args.entityType,
    voided.map((row) => row.id),
    args.providerId
  );
  const results: SyncResult[] = [];
  for (const { id: entityId, number } of voided) {
    const mapping = mappings.get(entityId);
    if (!mapping?.externalId) {
      results.push({
        status: "skipped",
        action: "none",
        localId: entityId,
        error: "Voided before it reached QuickBooks Online: nothing to void"
      });
      continue;
    }
    if (mapping.metadata?.voided === true) {
      results.push({
        status: "skipped",
        action: "none",
        localId: entityId,
        remoteId: mapping.externalId,
        error: "Already voided in QuickBooks Online"
      });
      continue;
    }

    try {
      await args.removeRemote(mapping.externalId);
    } catch (error) {
      if (stopsBatch(error)) throw error;
      const failure = qboVoidFailure(error, {
        label,
        number,
        remoteId: mapping.externalId
      });
      // A server error or a dropped connection fails this void alone: the
      // drain retries it, and the batch's other documents still go.
      results.push({
        status: "error",
        action: "none",
        localId: entityId,
        remoteId: mapping.externalId,
        error: failure ?? toSyncResultError(error)
      });
      continue;
    }

    await withTriggersDisabled(args.database, async (tx) => {
      await createMappingService(tx, args.companyId).link(
        args.entityType,
        entityId,
        args.providerId,
        mapping.externalId!,
        { metadata: { ...mapping.metadata, voided: true } }
      );
    });
    results.push({
      status: "success",
      action: "deleted",
      localId: entityId,
      remoteId: mapping.externalId
    });
  }

  const voidedIds = new Set(voided.map((row) => row.id));
  return {
    results,
    remaining: args.entityIds.filter((id) => !voidedIds.has(id))
  };
}

/**
 * A document syncer whose documents Carbon voids in QuickBooks: one voided
 * after it synced is removed there (`pushQboVoids`), not pushed again.
 */
export abstract class QboVoidingSyncer<
  TLocal,
  TRemote
> extends BaseEntitySyncer<TLocal, TRemote, QboWriteOmit> {
  /** The Carbon entity type, and the QuickBooks resource its void removes. */
  protected abstract readonly voidTarget: {
    entityType: QboVoidableEntity;
    resource: QboRemovableTransaction;
  };

  override async pushToAccounting(entityId: string): Promise<SyncResult> {
    if (this.config.enabled) {
      const voids = await this.pushVoids([entityId]);
      if (voids.results[0]) return voids.results[0];
    }
    return super.pushToAccounting(entityId);
  }

  override async pushBatchToAccounting(
    entityIds: string[]
  ): Promise<BatchSyncResult> {
    if (!this.config.enabled) return super.pushBatchToAccounting(entityIds);
    const voids = await this.pushVoids(entityIds);
    const rest =
      voids.remaining.length > 0
        ? await super.pushBatchToAccounting(voids.remaining)
        : null;
    return mergeQboBatchResults(voids.results, rest);
  }

  private pushVoids(entityIds: string[]) {
    const { entityType, resource } = this.voidTarget;
    return pushQboVoids({
      database: this.database,
      companyId: this.companyId,
      providerId: this.provider.id,
      entityType,
      entityIds,
      removeRemote: (remoteId) =>
        (this.provider as QboProvider).removeTransaction(resource, remoteId)
    });
  }
}

/** Voids first, then the normal push's batch, as one batch result. */
export function mergeQboBatchResults(
  voids: SyncResult[],
  rest: BatchSyncResult | null
): BatchSyncResult {
  const results = [...voids, ...(rest?.results ?? [])];
  return {
    results,
    successCount: results.filter((r) => r.status === "success").length,
    errorCount: results.filter((r) => r.status === "error").length,
    skippedCount: results.filter((r) => r.status === "skipped").length
  };
}

/**
 * How a void QuickBooks refused is recorded: a refused connection as itself,
 * closed books as PERIOD_LOCKED, QuickBooks' other refusals (400) as
 * REMOTE_VOID_REFUSED, which a person fixes there. Null for a server error or
 * a dropped connection: that void fails and is retried.
 */
export function qboVoidFailure(
  error: unknown,
  args: { label: string; number: string; remoteId: string }
): JournalEntrySyncFailure | null {
  const auth = providerAuthFailure(error);
  if (auth) return auth;
  if (error instanceof JournalEntrySyncError) return error.failure;
  if (!isQboValidationFault(error)) return null;
  return {
    errorCode: "REMOTE_VOID_REFUSED",
    warning: true,
    message: `QuickBooks Online refused to void ${args.label} ${args.number}: ${error.details.providerMessage ?? error.message}. If a payment or credit is applied to it in QuickBooks Online, remove it there, then retry.`,
    metadata: { remoteId: args.remoteId }
  };
}
