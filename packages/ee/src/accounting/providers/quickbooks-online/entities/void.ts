// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { KyselyDatabase } from "@carbon/database/client";
import type { Kysely } from "kysely";
import { createMappingService } from "../../../core/external-mapping";
import {
  type JournalEntrySyncFailure,
  providerAuthFailure
} from "../../../core/posting";
import type { BatchSyncResult, SyncResult } from "../../../core/types";
import { withTriggersDisabled } from "../../../core/utils";
import { isQboValidationFault } from "../provider";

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

  const mappingService = createMappingService(args.database, args.companyId);
  const results: SyncResult[] = [];
  for (const { id: entityId, number } of voided) {
    const mapping = await mappingService.getByEntity(
      args.entityType,
      entityId,
      args.providerId
    );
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
      const failure = qboVoidFailure(error, {
        label,
        number,
        remoteId: mapping.externalId
      });
      if (!failure) throw error;
      results.push({
        status: "error",
        action: "none",
        localId: entityId,
        remoteId: mapping.externalId,
        error: failure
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
 * QuickBooks' own refusal (400) as REMOTE_VOID_REFUSED, which a person fixes
 * there. Null for a server error or a dropped connection: the void fails and
 * is retried.
 */
export function qboVoidFailure(
  error: unknown,
  args: { label: string; number: string; remoteId: string }
): JournalEntrySyncFailure | null {
  const auth = providerAuthFailure(error);
  if (auth) return auth;
  if (!isQboValidationFault(error)) return null;
  return {
    errorCode: "REMOTE_VOID_REFUSED",
    warning: true,
    message: `QuickBooks Online refused to void ${args.label} ${args.number}: ${error.details.providerMessage ?? error.message}. If a payment or credit is applied to it in QuickBooks Online, remove it there, then retry.`,
    metadata: { remoteId: args.remoteId }
  };
}
