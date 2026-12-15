// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  pushReadyPaymentRequests,
  RAMP_PAYMENT_REQUEST_OVER_BALANCE,
  type RampClient
} from "@carbon/ee/ramp.server";
import {
  clearUnreportedRampPushOperations,
  type RampSyncContext,
  recordRampSyncFailures,
  resolveRampSyncOperations
} from "./ramp-sync-shared";

/**
 * The `ramp-payment-requests` step: sends the Ready requests and keeps their
 * Sync Activity rows. A request its invoice no longer owes is warned about
 * under its own code, so that warning clears when the invoice owes it again
 * or the request is Paid or Cancelled.
 *
 * @param codingIdentityIntegrationId - The integration whose coding options Ramp shows.
 */
export async function pushRampPaymentRequests(
  ctx: RampSyncContext,
  ramp: RampClient,
  codingIdentityIntegrationId?: string
) {
  const pushed = await pushReadyPaymentRequests({
    db: ctx.db,
    ramp,
    companyId: ctx.companyId,
    userId: ctx.createdBy,
    codingIdentityIntegrationId
  });
  const scope = {
    entityType: "paymentRequest",
    direction: "push-to-accounting"
  } as const;
  const overBalance = new Set(pushed.overBalance.map((item) => item.id));
  await recordRampSyncFailures(ctx, {
    ...scope,
    failures: pushed.overBalance,
    errorCode: RAMP_PAYMENT_REQUEST_OVER_BALANCE
  });
  await recordRampSyncFailures(ctx, {
    ...scope,
    failures: pushed.failed.filter((item) => !overBalance.has(item.id))
  });
  await resolveRampSyncOperations(ctx, {
    ...scope,
    entityIds: [...pushed.sent.map((item) => item.id), ...pushed.coveredAgain]
  });
  // A row someone retried, or one whose request is now Sent, Paid or
  // Cancelled: this run did not report it, so nothing is left to show.
  await clearUnreportedRampPushOperations(ctx, {
    entityType: scope.entityType,
    reportedIds: [...pushed.failed, ...pushed.overBalance].map(
      (item) => item.id
    ),
    staleWarningCode: RAMP_PAYMENT_REQUEST_OVER_BALANCE
  });
  return { sent: pushed.sent.length, failed: pushed.failed.length };
}
