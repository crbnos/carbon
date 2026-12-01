// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";

const logger = getLogger("jobs", "integration-topology");

/**
 * The company's integration rows, or a throw when they could not be read.
 *
 * "Carbon could not ask" is not "nobody owns it". An empty topology means no
 * ledger delegation, so a failed read would let TWO providers push the same
 * AP documents — fail the caller's step (Inngest retries it) instead.
 */
export function topologyRows<T>(
  rows: { data: T[] | null; error: { message: string } | null },
  companyId: string
): T[] {
  if (rows.error) {
    logger.error("Failed to read the company integration topology", {
      companyId,
      error: rows.error
    });
    throw new Error(
      `Failed to read integration topology for company ${companyId}: ${rows.error.message}`
    );
  }
  return rows.data ?? [];
}
