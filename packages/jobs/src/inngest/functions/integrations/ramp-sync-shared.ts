// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  clearResolvedSyncOperations,
  type createMappingService,
  insertTerminalSyncOperation,
  type SyncOperationDirection,
  type SyncOperationStatus,
  type SyncOperationTrigger
} from "@carbon/ee/accounting";
import {
  buildRampIdempotencyKey,
  confirmSyncs,
  parseVerifiedRampMinorAmount,
  RAMP_PAYMENT_REQUEST_OVER_BALANCE,
  type RampInboundFamily,
  type RampIntegrationMetadata,
  rampMinorAmountToMajor,
  validateRampCurrencyDecimals,
  validateRampExchangeRate
} from "@carbon/ee/ramp.server";
import { getAppUrl } from "@carbon/env";
import { trigger } from "@carbon/lib/trigger";
import { getLogger } from "@carbon/logger";
import { NotificationEvent } from "@carbon/notifications";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { getJobDatabaseClient } from "../../../db";
import {
  describeRampFamilyError,
  isRampFamilyOperation
} from "./ramp-sync-observability";

const logger = getLogger("jobs", "ramp-sync");

type CarbonClient = SupabaseClient<Database>;

const CHARGES_PATH = "/x/invoicing/charges";
const PURCHASE_INVOICE_PATH = "/x/purchase-invoice";
// `path.to.reimbursement(id)` in the ERP. Jobs cannot import app code, so the
// two are kept in step by hand — the document is a full page of its own, NOT a
// child of the invoicing list.
const REIMBURSEMENT_PATH = "/x/reimbursements";

export type SyncItem = {
  id: string;
  referenceId: string;
  deepLinkUrl?: string;
};
export type FailItem = { id: string; message: string };
export type FamilyResult = {
  created: number;
  reconfirmed: number;
  failed: number;
  error?: string;
  confirmError?: string;
};

export type RampSyncContext = {
  client: CarbonClient;
  db: ReturnType<typeof getJobDatabaseClient>;
  mapping: ReturnType<typeof createMappingService>;
  companyId: string;
  metadata: RampIntegrationMetadata;
  baseCurrency: string;
  companyGroupId: string | null;
  decimalsCache: Map<string, number>;
  exchangeRateCache: Map<string, number>;
  /** User the recorded sync operations are attributed to (integration configurer, else "system"). */
  createdBy: string;
  /** How this sync run was triggered — stamped on recorded sync operations. */
  trigger: SyncOperationTrigger;
};

/** What the Sync Activity helpers below read of a sync's context. */
export type RampSyncLedgerContext = Pick<
  RampSyncContext,
  "client" | "companyId" | "createdBy" | "trigger"
>;

const RAMP_INTEGRATION_ID = "ramp";

/**
 * Record each failed/skipped sync item as a terminal `Warning` operation on the
 * shared `accountingSyncOperation` ledger, so the integration's Sync Activity
 * tab shows WHY a Ramp record did not come through instead of it vanishing into
 * the Inngest logs. Idempotent per (entityType, entityId, direction): a
 * persistently-failing record does not stack rows. Failures to record are
 * logged, never thrown — observability must not fail the sync.
 *
 * A row the families own (`isRampFamilyOperation`) that Retry left `Pending`,
 * or an older push drain left `Failed`, is deleted first: the insert below
 * keeps any existing row, so it would otherwise hide the current reason.
 */
export async function recordRampSyncFailures(
  ctx: RampSyncLedgerContext,
  args: {
    entityType: string;
    direction: SyncOperationDirection;
    failures: FailItem[];
    errorCode?: string;
  }
): Promise<void> {
  if (isRampFamilyOperation(args.entityType, args.direction)) {
    await clearRampSyncOperations(ctx, {
      ...args,
      entityIds: args.failures.map((failure) => failure.id),
      statuses: ["Warning", "Pending", "Failed"]
    });
  }
  for (const failure of args.failures) {
    // Observability is strictly best-effort: a record that throws (or returns
    // an error) must never fail or pollute the family sync result.
    try {
      const { error } = await insertTerminalSyncOperation(ctx.client, {
        companyId: ctx.companyId,
        integration: RAMP_INTEGRATION_ID,
        entityType: args.entityType,
        entityId: failure.id,
        direction: args.direction,
        trigger: ctx.trigger,
        status: "Warning",
        errorCode: args.errorCode ?? "RAMP_SYNC_FAILED",
        errorMessage: failure.message,
        idempotencyKey: buildRampIdempotencyKey({
          companyId: ctx.companyId,
          operation: `sync-fail:${args.entityType}:${args.direction}`,
          scope: failure.id
        }),
        createdBy: ctx.createdBy
      });
      if (error) {
        logger.error("Failed to record a Ramp sync failure", {
          companyId: ctx.companyId,
          entityType: args.entityType,
          entityId: failure.id,
          error
        });
      }
    } catch (recordError) {
      logger.error("Recording a Ramp sync failure threw", {
        companyId: ctx.companyId,
        entityType: args.entityType,
        entityId: failure.id,
        error: recordError
      });
    }
  }
}

/** Tells whoever last saved the Ramp settings. Never throws. */
export async function notifyRampAttention(args: {
  companyId: string;
  /** `companyIntegration.updatedBy`. */
  userId: string | null | undefined;
  body: string;
}): Promise<{ notified: boolean }> {
  if (!args.userId || args.userId === "system") return { notified: false };
  try {
    await trigger("notify", {
      event: NotificationEvent.IntegrationSync,
      companyId: args.companyId,
      documentId: "ramp",
      title: "Ramp sync needs attention",
      body: args.body,
      recipient: { type: "user", userId: args.userId }
    });
  } catch (error) {
    logger.error("Failed to send the Ramp sync-failure notification", {
      companyId: args.companyId,
      error
    });
    return { notified: false };
  }
  return { notified: true };
}

/**
 * Clear any prior failed operation for records that synced successfully this
 * run — a Ramp charge recoded and posted after an earlier failure must drop out
 * of the Sync Activity inbox (Ramp's inbound families re-evaluate every run,
 * unlike accounting journals whose disposition is permanent). Logged, never
 * thrown.
 *
 * A row the families own (`isRampFamilyOperation`) also clears from `Pending`
 * and `Failed`. Sync Activity's Retry button moves a row back to `Pending` and
 * nothing queues that work: the families re-read every ready record and record
 * terminal rows themselves, and the push drain claims none of these rows. A
 * `Failed` one is what a drain left before it stopped claiming them. A purchase
 * order or bill PUSH keeps the `Warning`-only rule — there a `Pending` row is
 * real queued work the push drain owns, and it may have been enqueued by a
 * change made after this push.
 */
export async function resolveRampSyncOperations(
  ctx: RampSyncLedgerContext,
  args: {
    entityType: string;
    direction: SyncOperationDirection;
    entityIds: string[];
  }
): Promise<void> {
  await clearRampSyncOperations(ctx, {
    ...args,
    statuses: isRampFamilyOperation(args.entityType, args.direction)
      ? ["Warning", "Pending", "Failed"]
      : ["Warning"]
  });
}

/** Best-effort: clearing a ledger row must never fail the sync. */
async function clearRampSyncOperations(
  ctx: RampSyncLedgerContext,
  args: {
    entityType: string;
    direction: SyncOperationDirection;
    entityIds: string[];
    statuses: SyncOperationStatus[];
  }
): Promise<void> {
  try {
    const { error } = await clearResolvedSyncOperations(ctx.client, {
      companyId: ctx.companyId,
      integration: RAMP_INTEGRATION_ID,
      entityType: args.entityType,
      direction: args.direction,
      entityIds: args.entityIds,
      statuses: args.statuses
    });
    if (error) {
      logger.error("Failed to clear resolved Ramp sync operations", {
        companyId: ctx.companyId,
        entityType: args.entityType,
        error
      });
    }
  } catch (resolveError) {
    logger.error("Clearing resolved Ramp sync operations threw", {
      companyId: ctx.companyId,
      entityType: args.entityType,
      error: resolveError
    });
  }
}

/**
 * Clear the payment request push rows this run has nothing to say about: a
 * row someone retried (Pending, or Failed by an older drain), and an
 * over-balance warning whose request is no longer over its invoice's balance,
 * Paid or Cancelled. Any other Warning stays until its request is sent or a
 * person skips it: it may name a draft to discard in Ramp.
 * `reportedIds` are the requests this run recorded a row for. Never throws.
 */
export async function clearUnreportedPaymentRequestOperations(
  ctx: RampSyncContext,
  reportedIds: string[]
): Promise<void> {
  try {
    await ctx.db
      .deleteFrom("accountingSyncOperation")
      .where("companyId", "=", ctx.companyId)
      .where("integration", "=", RAMP_INTEGRATION_ID)
      .where("entityType", "=", "paymentRequest")
      .where("direction", "=", "push-to-accounting")
      .where((eb) =>
        eb.or([
          eb("status", "in", ["Pending", "Failed"]),
          eb.and([
            eb("status", "=", "Warning"),
            eb("errorCode", "=", RAMP_PAYMENT_REQUEST_OVER_BALANCE)
          ])
        ])
      )
      .$if(reportedIds.length > 0, (query) =>
        query.where("entityId", "not in", reportedIds)
      )
      .execute();
  } catch (error) {
    logger.error("Clearing resolved Ramp payment request operations threw", {
      companyId: ctx.companyId,
      error
    });
  }
}

/**
 * Clear the rows of records this run had nothing to say about. For a family
 * that compares every record on every run: a row for one that raised nothing is
 * about a problem that is gone. Never throws.
 *
 * @param failedIds - The records this run recorded, or will record, a row for.
 */
export async function clearSettledRampRows(
  ctx: RampSyncContext,
  entityType: string,
  failedIds: string[]
): Promise<void> {
  try {
    await ctx.db
      .deleteFrom("accountingSyncOperation")
      .where("companyId", "=", ctx.companyId)
      .where("integration", "=", RAMP_INTEGRATION_ID)
      .where("entityType", "=", entityType)
      .where("direction", "=", "pull-from-accounting")
      .where("status", "in", ["Warning", "Pending", "Failed"])
      .$if(failedIds.length > 0, (query) =>
        query.where("entityId", "not in", failedIds)
      )
      .execute();
  } catch (error) {
    logger.error("Clearing resolved Ramp rows threw", {
      companyId: ctx.companyId,
      entityType,
      error
    });
  }
}

/** Sync Activity entity type for a family that could not run, keyed by family. */
export const RAMP_FAMILY_ENTITY = "rampFamily";

const RAMP_FAMILY_LEDGER = {
  entityType: RAMP_FAMILY_ENTITY,
  direction: "pull-from-accounting" as const
};

/**
 * Record that a whole family stopped (a missing OAuth scope, a listing that
 * failed) as one Sync Activity row for that family. Without it the failure is
 * only in the run output, and the items the family never reached leave no row
 * at all. Never throws.
 */
export async function recordRampFamilyFailure(
  ctx: RampSyncContext,
  family: RampInboundFamily,
  error: unknown
): Promise<void> {
  const { errorCode, message } = describeRampFamilyError(error);
  await recordRampSyncFailures(ctx, {
    ...RAMP_FAMILY_LEDGER,
    errorCode,
    failures: [{ id: family, message }]
  });
}

/** Clear a family's row once the family has read every page. Never throws. */
export async function resolveRampFamilyFailure(
  ctx: RampSyncContext,
  family: RampInboundFamily
): Promise<void> {
  await resolveRampSyncOperations(ctx, {
    ...RAMP_FAMILY_LEDGER,
    entityIds: [family]
  });
}

/** Sync Activity entity type for a family's confirm, keyed by Ramp sync type. */
export const RAMP_SYNC_CONFIRM_ENTITY = "syncConfirm";

/**
 * Report a family's outcomes to Ramp (`POST /accounting/syncs`) and keep one
 * Sync Activity row per sync type in step with the result. A rejected confirm
 * leaves every item unsynced in Ramp even though Carbon recorded it, and used
 * to surface only in the logs and the run output (`confirmError`), so a clean
 * Sync Activity tab proved nothing. Now a rejected or partly rejected confirm
 * records a Warning, and the next clean confirm clears it. Never throws.
 */
export async function confirmRampSyncs(
  ctx: RampSyncContext,
  result: FamilyResult,
  args: { syncType: string; successful: SyncItem[]; failed: FailItem[] }
): Promise<void> {
  const ledger = {
    entityType: RAMP_SYNC_CONFIRM_ENTITY,
    direction: "pull-from-accounting" as const
  };
  let problem: { errorCode: string; message: string } | null = null;
  try {
    const { missing } = await confirmSyncs(ctx.client, ctx.companyId, args);
    if (missing.length > 0) {
      problem = {
        errorCode: "RAMP_CONFIRM_PARTIAL",
        message: `Ramp could not find ${missing.length} of the records Carbon confirmed, so they stay unsynced in Ramp: ${missing.join(", ")}`
      };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error("Ramp sync confirm failed", {
      companyId: ctx.companyId,
      syncType: args.syncType,
      error
    });
    result.confirmError = message;
    problem = {
      errorCode: "RAMP_CONFIRM_FAILED",
      message: `Ramp rejected the confirmation, so every record in it stays unsynced in Ramp: ${message}`
    };
  }

  if (problem) {
    await recordRampSyncFailures(ctx, {
      ...ledger,
      errorCode: problem.errorCode,
      failures: [{ id: args.syncType, message: problem.message }]
    });
  } else {
    await resolveRampSyncOperations(ctx, {
      ...ledger,
      entityIds: [args.syncType]
    });
  }
}

export async function verifyCostCenters(
  ctx: RampSyncContext,
  lines: ReadonlyArray<{ costCenterId: string | null }>
): Promise<string | null> {
  const ids = [
    ...new Set(
      lines
        .map((line) => line.costCenterId)
        .filter((id): id is string => Boolean(id))
    )
  ];
  if (ids.length === 0) return null;
  const { data, error } = await ctx.client
    .from("costCenter")
    .select("id")
    .in("id", ids)
    .eq("companyId", ctx.companyId);
  if (error) return `Failed to verify cost centers: ${error.message}`;
  const known = new Set((data ?? []).map((row) => row.id));
  if (ids.some((id) => !known.has(id))) {
    return "Line is coded to a cost center Carbon doesn't recognize — recode it in Ramp";
  }
  return null;
}

export async function verifyProjects(
  ctx: RampSyncContext,
  lines: ReadonlyArray<{ projectId: string | null }>
): Promise<string | null> {
  const ids = [
    ...new Set(
      lines
        .map((line) => line.projectId)
        .filter((id): id is string => Boolean(id))
    )
  ];
  if (ids.length === 0) return null;
  const { data, error } = await ctx.client
    .from("project")
    .select("id")
    .in("id", ids)
    .eq("companyId", ctx.companyId);
  if (error) return `Failed to verify projects: ${error.message}`;
  const known = new Set((data ?? []).map((row) => row.id));
  if (ids.some((id) => !known.has(id))) {
    return "Line is coded to a project Carbon doesn't recognize — recode it in Ramp";
  }
  return null;
}

export function chargesDeepLinkUrl(): string {
  return `${getAppUrl()}${CHARGES_PATH}`;
}

export function invoiceDeepLinkUrl(invoiceRowId: string): string {
  return `${getAppUrl()}${PURCHASE_INVOICE_PATH}/${invoiceRowId}`;
}

export function purchaseOrderDeepLinkUrl(purchaseOrderId: string): string {
  return `${getAppUrl()}/x/purchase-order/${purchaseOrderId}`;
}

export function reimbursementDeepLinkUrl(reimbursementRowId: string): string {
  return `${getAppUrl()}${REIMBURSEMENT_PATH}/${reimbursementRowId}`;
}

export async function getRampCurrencyDecimals(
  ctx: RampSyncContext,
  currencyCode: string
): Promise<number> {
  const cached = ctx.decimalsCache.get(currencyCode);
  if (cached !== undefined) return cached;
  if (!ctx.companyGroupId) {
    throw new Error(
      `Cannot resolve currency precision for ${currencyCode}: company group is missing`
    );
  }
  const { data, error } = await ctx.client
    .from("currency")
    .select("decimalPlaces")
    .eq("companyGroupId", ctx.companyGroupId)
    .eq("code", currencyCode)
    .maybeSingle();
  if (error) {
    throw new Error(
      `Failed to resolve currency precision for ${currencyCode}: ${error.message}`
    );
  }
  const validated = validateRampCurrencyDecimals(
    data?.decimalPlaces,
    currencyCode
  );
  if (!validated.ok) throw new Error(validated.error);
  ctx.decimalsCache.set(currencyCode, validated.value);
  return validated.value;
}

export async function getRampExchangeRate(
  ctx: RampSyncContext,
  currencyCode: string
): Promise<number> {
  if (currencyCode === ctx.baseCurrency) return 1;
  const cached = ctx.exchangeRateCache.get(currencyCode);
  if (cached !== undefined) return cached;
  const { data, error } = await ctx.client.rpc("get_exchange_rate", {
    p_company_id: ctx.companyId,
    p_currency_code: currencyCode
  });
  if (error) {
    throw new Error(
      `Failed to resolve exchange rate for ${currencyCode}: ${error.message}`
    );
  }
  const validated = validateRampExchangeRate(data, currencyCode);
  if (!validated.ok) throw new Error(validated.error);
  ctx.exchangeRateCache.set(currencyCode, validated.value);
  return validated.value;
}

export async function normalizeVerifiedMinorAmount(
  ctx: RampSyncContext,
  value: unknown,
  expectedCurrencyCode: string,
  label: string,
  options: { allowDifferentCurrency?: boolean } = {}
): Promise<{ ok: true; value: number } | { ok: false; error: string }> {
  const parsed = parseVerifiedRampMinorAmount(value, label);
  if (!parsed.ok) return parsed;
  const sourceCurrencyCode = parsed.value.currencyCode ?? expectedCurrencyCode;
  if (
    !options.allowDifferentCurrency &&
    sourceCurrencyCode !== expectedCurrencyCode
  ) {
    return {
      ok: false,
      error: `${label} currency ${sourceCurrencyCode} does not match ${expectedCurrencyCode}`
    };
  }
  try {
    const decimals = await getRampCurrencyDecimals(ctx, sourceCurrencyCode);
    return {
      ok: true,
      value: rampMinorAmountToMajor(parsed.value, sourceCurrencyCode, decimals)
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

function extension(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : "";
}

export function documentTypeForFile(
  fileName: string
): Database["public"]["Enums"]["documentType"] {
  const ext = extension(fileName);
  if (ext === "pdf") return "PDF";
  if (["png", "jpg", "jpeg", "gif", "webp", "heic"].includes(ext)) {
    return "Image";
  }
  return "Other";
}
