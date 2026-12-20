// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { readClaimsFresh } from "@carbon/auth";
import { getUserScopedClient } from "@carbon/auth/client.server";
import {
  MAX_BULK_PROBLEMS,
  type TableBulkActionResult,
  type TableJobContext
} from "@carbon/jobs/inngest";
import { getLogger } from "@carbon/logger";
import type { TableJobClaims } from "~/utils/table-jobs";

const logger = getLogger("erp", "table-jobs");

/** Bypasses the permission cache, which can hold a revoked permission for an hour.
 *  Throws on a failed read, so the step retries instead of telling the user they lost access. */
export async function readClaims({
  companyId,
  userId
}: TableJobContext): Promise<TableJobClaims> {
  try {
    return await readClaimsFresh(
      await getUserScopedClient(userId),
      userId,
      companyId
    );
  } catch (error) {
    logger.error("Failed to read the claims of a table job's user", {
      companyId,
      userId,
      error
    });
    throw error;
  }
}

type RowProblem = { readableId: string; message: string };

/** The notification's line per failed row, then per row done with a warning. */
export function problemLines(
  failed: RowProblem[],
  warnings: RowProblem[] = []
): Pick<TableBulkActionResult, "problems" | "problemCount"> {
  const lines = [
    ...failed.map((p) => `${p.readableId}: ${p.message}`),
    ...warnings.map((p) => `${p.readableId} (done): ${p.message}`)
  ];
  if (lines.length === 0) return {};
  return {
    problems: lines.slice(0, MAX_BULK_PROBLEMS),
    problemCount: lines.length
  };
}
