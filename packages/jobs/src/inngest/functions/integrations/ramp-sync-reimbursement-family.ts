// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type RampClient,
  type RampReimbursement
} from "@carbon/ee/ramp.server";
import { getLogger } from "@carbon/logger";
import { recordRampFamilyError } from "./ramp-sync-observability";
import {
  isRampEntityInScope,
  isRampInboundFamilyEnabled
} from "./ramp-sync-policy";
import { syncRampReimbursement } from "./ramp-sync-reimbursement";
import {
  confirmRampSyncs,
  type FailItem,
  type FamilyResult,
  getRampCurrencyDecimals,
  getRampExchangeRate,
  normalizeVerifiedMinorAmount,
  type RampSyncContext,
  recordRampFamilyFailure,
  recordRampSyncFailures,
  reimbursementDeepLinkUrl,
  resolveRampFamilyFailure,
  resolveRampSyncOperations,
  type SyncItem
} from "./ramp-sync-shared";

const logger = getLogger("jobs", "ramp-sync");

export async function syncRampReimbursements(
  ctx: RampSyncContext,
  ramp: RampClient,
  entityId: string | undefined
): Promise<FamilyResult> {
  const { companyId, metadata } = ctx;
  const result: FamilyResult = { created: 0, reconfirmed: 0, failed: 0 };
  if (!isRampInboundFamilyEnabled("reimbursements", metadata)) {
    return result;
  }

  const successful: SyncItem[] = [];
  const failed: FailItem[] = [];

  try {
    for await (const page of ramp.listReimbursements({
      sync_status: "SYNC_READY"
    })) {
      for (const reimbursement of page as RampReimbursement[]) {
        if (!isRampEntityInScope(entityId, reimbursement.entity_id)) {
          continue;
        }
        const outcome = await syncRampReimbursement(
          {
            companyId: ctx.companyId,
            actorId: "system",
            baseCurrency: ctx.baseCurrency,
            companyGroupId: ctx.companyGroupId,
            reimbursementBankAccountId: metadata.reimbursementBankAccountId,
            statementBankAccountId: metadata.statementBankAccountId,
            db: ctx.db,
            client: ctx.client,
            getDecimals: (currencyCode) =>
              getRampCurrencyDecimals(ctx, currencyCode),
            getExchangeRate: (currencyCode) =>
              getRampExchangeRate(ctx, currencyCode),
            normalizeAmount: (value, currencyCode, label) =>
              normalizeVerifiedMinorAmount(ctx, value, currencyCode, label),
            // There is deliberately no posting seam here. An imported spend
            // document lands Draft and is posted by a human once its coding has
            // been reviewed — see
            // `.ai/specs/implemented/2026-09-23-editable-imported-spend-documents.md`.
            reimbursementDeepLinkUrl
          },
          reimbursement
        );
        if ("ok" in outcome) successful.push(outcome.ok);
        else failed.push(outcome.fail);
      }
    }
    await resolveRampFamilyFailure(ctx, "reimbursements");
  } catch (familyError) {
    logger.error("Ramp reimbursements drain failed", {
      companyId,
      error: familyError
    });
    recordRampFamilyError(result, familyError);
    await recordRampFamilyFailure(ctx, "reimbursements", familyError);
  }

  await confirmRampSyncs(ctx, result, {
    syncType: "REIMBURSEMENT_SYNC",
    successful,
    failed
  });

  result.created = successful.length;
  result.failed += failed.length;

  await recordRampSyncFailures(ctx, {
    entityType: "reimbursement",
    direction: "pull-from-accounting",
    failures: failed
  });
  await resolveRampSyncOperations(ctx, {
    entityType: "reimbursement",
    direction: "pull-from-accounting",
    entityIds: successful.map((item) => item.id)
  });
  return result;
}
