// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * The pick-order pool read: server-only, the half of `./pick-order` that needs
 * a database. Takes a Kysely handle or a transaction, so a posting reads the
 * pool under the locks it already holds.
 */
import { type Kysely, sql, type Transaction } from "kysely";
import type { KyselyDatabase } from "./client.ts";
import {
  type PickMethodSortMethod,
  type PoolLot,
  sortLotsByPickMethod,
  unexpiredLots
} from "./pick-order.ts";

type Db = Kysely<KyselyDatabase> | Transaction<KyselyDatabase>;

type PoolRow = {
  splitFromEntityId: string | null;
  trackedEntityId: string;
  readableId: string | null;
  storageUnitId: string | null;
  storageUnitName: string | null;
  availableQuantity: number | string | null;
  createdAt: Date | string | null;
  expirationDate: string | null;
  projectId: string | null;
};

/** The item's pick order at the location; `"Default"` when it has none. */
async function readSortMethod(
  db: Db,
  args: { companyId: string; itemId: string; locationId: string }
): Promise<PickMethodSortMethod> {
  const row = await db
    .selectFrom("pickMethod")
    .select("sortMethod")
    .where("companyId", "=", args.companyId)
    .where("itemId", "=", args.itemId)
    .where("locationId", "=", args.locationId)
    .executeTakeFirst();
  return row?.sortMethod ?? "Default";
}

/**
 * A timestamp as an ISO instant (`…Z`), so every reader hands the ranking the
 * same string. pg hands a timestamptz over as a JS Date, although the types
 * say string.
 */
function toIsoInstant(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" && value ? value : null;
}

/**
 * The pool every pick-order caller ranks: the item's Available batches at the
 * location and in the job's stripes, less lineside, non-nettable, allocated
 * and expired stock, one row per batch, in pick order.
 */
export async function readPickOrderPool(
  db: Db,
  args: {
    companyId: string;
    itemId: string;
    locationId: string;
    projectIds: (string | null)[]; // stripes in draw order; [null] = common stock
    today: string; // YYYY-MM-DD on the company's calendar, as the expired-batch gate judges
  }
): Promise<{ sortMethod: PickMethodSortMethod; lots: PoolLot[] }> {
  const sortMethod = await readSortMethod(db, args);

  const { rows } = await sql<PoolRow>`
    SELECT pool.*, te.attributes ->> 'Split From Entity ID' AS "splitFromEntityId"
    FROM get_available_tracked_entities(
      p_item_id => ${args.itemId},
      p_company_id => ${args.companyId},
      p_location_id => ${args.locationId},
      p_exclude_lineside => true,
      p_exclude_allocated => true,
      p_sort_method => ${sortMethod},
      p_project_ids => ${args.projectIds}::text[],
      p_exclude_non_nettable => true
    ) pool
    LEFT JOIN "trackedEntity" te ON te.id = pool."trackedEntityId"
      AND te."companyId" = ${args.companyId}
      AND ${sortMethod}::text IN ('FIFO', 'LIFO')
  `.execute(db);

  // A batch holding stock in two stripes comes back once per stripe; it is
  // drawn from the first stripe in draw order.
  const stripeIndex = (projectId: string | null) => {
    const index = args.projectIds.indexOf(projectId);
    return index === -1 ? args.projectIds.length : index;
  };
  const byBatch = new Map<string, PoolLot>();
  for (const row of rows) {
    const lot: PoolLot = {
      trackedEntityId: row.trackedEntityId,
      splitFromEntityId: row.splitFromEntityId,
      readableId: row.readableId,
      availableQuantity: Number(row.availableQuantity ?? 0),
      // DATE arrives as a string (client.ts parser).
      expirationDate: row.expirationDate
        ? row.expirationDate.slice(0, 10)
        : null,
      createdAt: toIsoInstant(row.createdAt),
      projectId: row.projectId,
      storageUnitId: row.storageUnitId,
      storageUnitName: row.storageUnitName
    };
    if (lot.availableQuantity <= 0) continue;
    const seen = byBatch.get(lot.trackedEntityId);
    if (!seen || stripeIndex(lot.projectId) < stripeIndex(seen.projectId)) {
      byBatch.set(lot.trackedEntityId, lot);
    }
  }

  return {
    sortMethod,
    lots: sortLotsByPickMethod(
      unexpiredLots([...byBatch.values()], args.today),
      sortMethod,
      args.projectIds
    )
  };
}
