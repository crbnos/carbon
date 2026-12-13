// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  patchRampCursor,
  type RampClient,
  type RampRepayment,
  scaleRepaymentLines
} from "@carbon/ee/ramp.server";
import { getLogger } from "@carbon/logger";
import { createAndPostTransaction } from "./ramp-sync-card";
import { recordRampFamilyError } from "./ramp-sync-observability";
import {
  isRampEntityInScope,
  isRampInboundFamilyEnabled
} from "./ramp-sync-policy";
import {
  type FailItem,
  type FamilyResult,
  getRampCurrencyDecimals,
  normalizeVerifiedMinorAmount,
  type RampSyncContext,
  recordRampFamilyFailure,
  recordRampSyncFailures,
  resolveRampFamilyFailure,
  resolveRampSyncOperations
} from "./ramp-sync-shared";

const logger = getLogger("jobs", "ramp-sync");

const REPAYMENT_REPAID_STATUS = "REPAID";
// Repayment.funding_method is a free string; only "ach" is demonstrated by
// Ramp's OpenAPI example (2026-09-11). Do not guess an offset for other values.
const REPAYMENT_BANK_FUNDING = "ach";

export function isVerifiedRepaymentFunding(
  method: string | null | undefined
): boolean {
  return method === REPAYMENT_BANK_FUNDING;
}

function instantMinusOneSecond(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  // Full-instant transform (not a calendar-day derivation) — allowed server-side.
  return new Date(ms - 1000).toISOString();
}

/**
 * Compute the next repayment cursor = `min(max(processed), min(failed) - 1s)`.
 * A failed item pulls the cursor back before its own `repaid_at` so the next
 * sweep re-lists it (only advance over provably-covered work). Returns `null`
 * when nothing was seen.
 */
function computeRepaymentCursor(
  processedRepaidAt: string[],
  failedRepaidAt: string[]
): string | null {
  let candidate: string | null = null;
  if (processedRepaidAt.length > 0) {
    candidate = processedRepaidAt.reduce((max, cur) =>
      Date.parse(cur) > Date.parse(max) ? cur : max
    );
  }
  if (failedRepaidAt.length > 0) {
    const minFailed = failedRepaidAt.reduce((min, cur) =>
      Date.parse(cur) < Date.parse(min) ? cur : min
    );
    const cappedFailed = instantMinusOneSecond(minFailed);
    if (
      candidate === null ||
      Date.parse(cappedFailed) < Date.parse(candidate)
    ) {
      candidate = cappedFailed;
    }
  }
  return candidate;
}

export async function syncRampRepayments(
  ctx: RampSyncContext,
  ramp: RampClient,
  entityId: string | undefined,
  cardLiabilityAccountId: string | undefined,
  integrationUpdatedAt: string | null | undefined
): Promise<FamilyResult> {
  const { client, companyId, metadata } = ctx;
  const integrationRow = { data: { updatedAt: integrationUpdatedAt } };
  const result: FamilyResult = { created: 0, reconfirmed: 0, failed: 0 };
  // Repayments ride the same expense-recording gate as reimbursements.
  if (!isRampInboundFamilyEnabled("repayments", metadata)) {
    return result;
  }
  if (!cardLiabilityAccountId || !metadata.statementBankAccountId) {
    return result;
  }

  // Cursor default: the integration's connect time (its row `updatedAt`).
  const cursor =
    metadata.cursors?.repaymentsRepaidAt ??
    integrationRow.data?.updatedAt ??
    undefined;

  const processedRepaidAt: string[] = [];
  const failedRepaidAt: string[] = [];
  const repaymentFailures: FailItem[] = [];
  const processedIds: string[] = [];
  let created = 0;
  let reconfirmed = 0;
  let failed = 0;

  try {
    for await (const page of ramp.listRepayments(
      cursor ? { from_repaid_at: cursor } : {}
    )) {
      for (const repayment of page as RampRepayment[]) {
        if (!isRampEntityInScope(entityId, repayment.entity_id)) continue;
        if (repayment.status !== REPAYMENT_REPAID_STATUS) continue;
        const repaidAt = repayment.repaid_at ?? null;
        const failRepayment = (message: string) => {
          failed += 1;
          if (repaidAt) failedRepaidAt.push(repaidAt);
          repaymentFailures.push({ id: repayment.id, message });
        };
        if (!isVerifiedRepaymentFunding(repayment.funding_method)) {
          const message = `Unsupported funding method: ${repayment.funding_method || "missing"}`;
          failRepayment(message);
          result.error ??= `Repayment ${repayment.id} has ${message}`;
          continue;
        }

        // Idempotency: already synced (no Ramp confirm exists — mapping is it).
        const existing = await ctx.mapping.getEntityId(
          "ramp",
          `repayment:${repayment.id}`,
          "charge"
        );
        if (existing) {
          reconfirmed += 1;
          processedIds.push(repayment.id);
          if (repaidAt) processedRepaidAt.push(repaidAt);
          continue;
        }

        // Resolve the ORIGINAL charge via its mapping.
        const originalRampId = repayment.original_transaction_id;
        if (!originalRampId) {
          failRepayment("No original_transaction_id on the repayment");
          logger.error("Ramp repayment has no original transaction; skipped", {
            companyId,
            repaymentId: repayment.id
          });
          continue;
        }
        const originalEntityId = await ctx.mapping.getEntityId(
          "ramp",
          originalRampId,
          "charge"
        );
        if (!originalEntityId) {
          failRepayment(
            `Original transaction ${originalRampId} is not synced yet`
          );
          logger.error(
            "Original transaction of a Ramp repayment is not synced yet; skipped",
            { companyId, repaymentId: repayment.id, originalRampId }
          );
          continue;
        }

        const original = await ctx.client
          .from("charge")
          .select("amount, currencyCode")
          .eq("id", originalEntityId)
          .eq("companyId", companyId)
          .maybeSingle();
        if (!original.data) {
          failRepayment(`Original charge ${originalEntityId} no longer exists`);
          logger.error(
            "Original charge of a Ramp repayment no longer exists; skipped",
            { companyId, repaymentId: repayment.id, originalEntityId }
          );
          continue;
        }
        const originalLines = await ctx.client
          .from("chargeLine")
          .select("accountId, amount, costCenterId, projectId, description")
          .eq("chargeId", originalEntityId)
          .eq("companyId", companyId)
          .order("sequence", { ascending: true });
        if (originalLines.error) {
          failRepayment(
            `Failed to load original lines: ${originalLines.error.message}`
          );
          logger.error(
            "Failed to load the original lines of a Ramp repayment",
            { companyId, repaymentId: repayment.id, error: originalLines.error }
          );
          continue;
        }

        const currencyCode =
          repayment.currency_code ??
          original.data.currencyCode ??
          ctx.baseCurrency;
        let decimals: number;
        try {
          decimals = await getRampCurrencyDecimals(ctx, currencyCode);
        } catch (error) {
          failRepayment("Invalid currency precision");
          logger.error("Ramp repayment has invalid currency precision", {
            companyId,
            repaymentId: repayment.id,
            error
          });
          continue;
        }
        const normalizedAmount = await normalizeVerifiedMinorAmount(
          ctx,
          repayment.repayment_amount ?? repayment.amount,
          currencyCode,
          "Repayment amount"
        );
        if (!normalizedAmount.ok) {
          failRepayment(`Amount is invalid: ${normalizedAmount.error}`);
          logger.error("Ramp repayment amount is invalid", {
            companyId,
            repaymentId: repayment.id,
            reason: normalizedAmount.error
          });
          continue;
        }
        const repaymentAmount = Math.abs(normalizedAmount.value);

        const scaled = scaleRepaymentLines(
          (originalLines.data ?? []).map((line) => ({
            accountId: line.accountId,
            amount: line.amount,
            costCenterId: line.costCenterId,
            projectId: line.projectId,
            description: line.description
          })),
          repaymentAmount,
          original.data.amount,
          decimals
        );

        const offsetAccountId = metadata.statementBankAccountId;

        const transactionDate = repaidAt?.slice(0, 10);
        if (!transactionDate) {
          failRepayment("No repaid_at date on the repayment");
          logger.error("Ramp repayment has no repaid date; skipped", {
            companyId,
            repaymentId: repayment.id
          });
          continue;
        }

        const outcome = await createAndPostTransaction(ctx, {
          rampId: `repayment:${repayment.id}`,
          type: "Repayment",
          amount: repaymentAmount,
          currencyCode,
          transactionDate,
          postingDate: transactionDate,
          cardAccountId: cardLiabilityAccountId,
          offsetAccountId,
          merchantName: null,
          supplierId: null,
          cardHolderName: null,
          memo: `Ramp repayment ${repayment.id}`,
          lines: scaled.map((line) => ({
            accountId: line.accountId,
            amount: line.amount,
            costCenterId: line.costCenterId,
            projectId: line.projectId,
            description: line.description
          })),
          receiptIds: [],
          getReceipt: (id) => ramp.getReceipt(id)
        });
        if ("ok" in outcome) {
          created += 1;
          processedIds.push(repayment.id);
          if (repaidAt) processedRepaidAt.push(repaidAt);
        } else {
          failRepayment(outcome.fail.message);
          logger.error("Ramp repayment failed", {
            companyId,
            repaymentId: repayment.id,
            reason: outcome.fail.message
          });
        }
      }
    }
    await resolveRampFamilyFailure(ctx, "repayments");
  } catch (familyError) {
    logger.error("Ramp repayments drain failed", {
      companyId,
      error: familyError
    });
    recordRampFamilyError(result, familyError);
    await recordRampFamilyFailure(ctx, "repayments", familyError);
  }

  // Advance the cursor to min(max(processed), min(failed) - 1s) so failed
  // items are re-listed next sweep (there is no Ramp confirm for repayments).
  const nextCursor = computeRepaymentCursor(processedRepaidAt, failedRepaidAt);
  if (nextCursor) {
    await patchRampCursor(client, companyId, "repaymentsRepaidAt", nextCursor);
  }

  result.created = created;
  result.reconfirmed = reconfirmed;
  result.failed += failed;

  await recordRampSyncFailures(ctx, {
    entityType: "repayment",
    direction: "pull-from-accounting",
    failures: repaymentFailures
  });
  await resolveRampSyncOperations(ctx, {
    entityType: "repayment",
    direction: "pull-from-accounting",
    entityIds: processedIds
  });
  return result;
}
