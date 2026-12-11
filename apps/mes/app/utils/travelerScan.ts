// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TravelerScanResponse } from "#/routes/x+/traveler.scan";
import { path } from "#/utils/path";

export type TravelerScanRequest = {
  code: string;
  operationId?: string;
  trackedEntityId?: string;
  jobOperationStepId?: string;
  unitNumber?: number;
};

/**
 * The last scan whose response never arrived (no answer, or the server could
 * not finish). Kept in this tab only, so the operator's next scan of the same
 * request is recognised as a retry of it.
 */
let unanswered: { request: string; attemptId: string } | null = null;

/**
 * Sends a scanned label to the server, which decides what it means. Resolves
 * to where the operator goes next (`href`), or a refusal (`href: null`).
 *
 * Each scan carries an attempt id. Scanning the same request again after its
 * response was lost reuses that id, so a scan the server already applied
 * answers as it did the first time instead of fitting a second part. Any
 * other scan, or a scan after an answer, is a new attempt.
 */
export async function postTravelerScan(
  body: TravelerScanRequest
): Promise<TravelerScanResponse & { status: number }> {
  const request = JSON.stringify(body);
  const attemptId =
    unanswered?.request === request
      ? unanswered.attemptId
      : crypto.randomUUID();
  const lost = (status: number) => {
    unanswered = { request, attemptId };
    return {
      href: null,
      operationId: null,
      trackedEntityId: null,
      message: "Could not look up this label. Try again.",
      status
    };
  };
  try {
    const response = await fetch(path.to.travelerScan, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, attemptId })
    });
    if (response.status >= 500) {
      const result = (await response
        .json()
        .catch(() => null)) as TravelerScanResponse | null;
      const failed = lost(response.status);
      return { ...failed, message: result?.message ?? failed.message };
    }
    unanswered = null;
    const result = (await response.json()) as TravelerScanResponse;
    return { ...result, status: response.status };
  } catch {
    return lost(0);
  }
}
