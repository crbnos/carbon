// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { RampApiError } from "@carbon/ee/ramp.server";
import { rampSyncerRegistry } from "@carbon/ee/ramp/entities";

export type RampFailureResult = {
  failed: number;
  error?: string;
  confirmError?: string;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Keep a family-level drain failure visible in both counts and step output. */
export function recordRampFamilyError(
  result: RampFailureResult,
  error: unknown
): void {
  result.failed += 1;
  result.error = errorMessage(error);
}

/**
 * What Sync Activity says when a whole family could not run. Ramp answers a
 * token that lacks the family's scope with 403 `DEVELOPER_7100`, which only a
 * reconnect fixes.
 */
export function describeRampFamilyError(error: unknown): {
  errorCode: "RAMP_SCOPE_MISSING" | "RAMP_FAMILY_FAILED";
  message: string;
} {
  const message = errorMessage(error);
  return error instanceof RampApiError &&
    error.status === 403 &&
    error.code === "DEVELOPER_7100"
    ? {
        errorCode: "RAMP_SCOPE_MISSING",
        message: `Ramp refused this sync because the connection lacks a permission. Reconnect Ramp to grant it. ${message}`
      }
    : {
        errorCode: "RAMP_FAMILY_FAILED",
        message: `This Ramp sync stopped before it finished: ${message}`
      };
}

/**
 * Whether the Ramp jobs write and clear this ledger row themselves: every
 * pull, and the push of an entity type no syncer handles. The push drain owns
 * the rest (`SPEND_DRAIN_ONLY`).
 */
export function isRampFamilyOperation(
  entityType: string,
  direction: "push-to-accounting" | "pull-from-accounting"
): boolean {
  return (
    direction === "pull-from-accounting" || !(entityType in rampSyncerRegistry)
  );
}

/** Count item/drain failures plus confirmation failures that need attention. */
export function countRampSyncFailures(
  results: ReadonlyArray<RampFailureResult>
): number {
  return results.reduce(
    (total, result) => total + result.failed + (result.confirmError ? 1 : 0),
    0
  );
}
