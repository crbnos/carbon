// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The lots an issue would draw, for the MES's Issue dialog and scans and the
// ERP's `production_getSuggestedIssueLots`. Server only: the pool is a Kysely
// read, and `./material-issue` reaches the MES's browser bundle.

import type { Database } from "@carbon/database";
import { getCompanyTimeZone } from "@carbon/database";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import {
  greedyFillAllocation,
  type SuggestedAllocationLot
} from "@carbon/database/pick-order";
import { readPickOrderPool } from "@carbon/database/pick-order-reads";
import { datetime } from "@carbon/utils/datetime";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getJobOperationIssueScope } from "./material-issue";
import { type FloorRefusal, floorRefusal } from "./refusal";

/**
 * The lots the pick order takes first for `quantity` of an item at a
 * location: the pick-order pool (`readPickOrderPool`), filled greedily. Empty
 * when nothing is available or the quantity is not positive.
 */
export async function suggestLotsAtLocation(
  db: Kysely<KyselyDatabase>,
  args: {
    itemId: string;
    companyId: string;
    locationId: string;
    quantity: number;
    /** The job's stripes in draw order (`getJobOperationIssueScope`); common stock when omitted. */
    projectIds?: (string | null)[];
  }
): Promise<SuggestedAllocationLot[]> {
  if (args.quantity <= 0) return [];
  // The issue posting's expired-batch gate uses the company's day: suggest what it accepts.
  const today = datetime
    .today(await getCompanyTimeZone(db, args.companyId))
    .toString();
  const { lots } = await readPickOrderPool(db, {
    companyId: args.companyId,
    itemId: args.itemId,
    locationId: args.locationId,
    projectIds: args.projectIds ?? [null],
    today
  });
  return greedyFillAllocation(lots, args.quantity);
}

/**
 * The lots an issue of `quantity` of a tracked item to a job operation would
 * draw: the job's own location and stock stripes, the item's pick order
 * (FEFO, FIFO), never an expired or allocated lot. Empty when nothing is in
 * stock there; a failed read is refused, never read as no stock.
 */
export async function suggestIssueLots(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    jobOperationId: string;
    itemId: string;
    quantity: number;
  }
): Promise<{ ok: true; lots: SuggestedAllocationLot[] } | FloorRefusal> {
  const scope = await getJobOperationIssueScope(client, {
    jobOperationId: args.jobOperationId,
    companyId: args.companyId
  });
  if (scope.error) {
    return floorRefusal("internal", "Failed to read the job's location", {
      cause: scope.error
    });
  }
  if (!scope.locationId) return { ok: true, lots: [] };
  try {
    const lots = await suggestLotsAtLocation(db, {
      itemId: args.itemId,
      companyId: args.companyId,
      locationId: scope.locationId,
      quantity: args.quantity,
      projectIds: scope.stripes
    });
    return { ok: true, lots };
  } catch (cause) {
    return floorRefusal("internal", "Failed to read the lots in stock", {
      cause
    });
  }
}
