// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Pure pick-order ranking, shared by the MES suggestion, the job issue
 * operation and the tracked-entity picker. Client-safe: no `kysely`, `pg` or
 * `@supabase` import. The pool read is in `./pick-order-reads`.
 */
import { round } from "./precision";

export type SuggestedAllocationLot = {
  trackedEntityId: string;
  readableId: string | null;
  quantity: number;
  expirationDate: string | null;
  storageUnitId: string | null;
  storageUnitName: string | null;
  /**
   * The shelf parent this lot was split from at pick time
   * ("Split From Entity ID"), when the source loads it. Lets the Issue modal
   * resolve a scanned shelf label to its allocated lineside child.
   */
  splitFromEntityId?: string | null;
};

export type PickMethodSortMethod = "Default" | "FEFO" | "FIFO" | "LIFO";

/** One batch of the pool: an Available batch with stock at the location. */
export type PoolLot = {
  splitFromEntityId?: string | null;
  trackedEntityId: string;
  readableId: string | null;
  availableQuantity: number;
  expirationDate: string | null; // YYYY-MM-DD
  createdAt: string | null; // ISO instant
  /** The stock stripe the batch is drawn from: a project, or null for common stock. */
  projectId: string | null;
  storageUnitId?: string | null;
  storageUnitName?: string | null;
};

type RankableLot = {
  splitFromEntityId?: string | null;
  /** The lot's id, as `id` or `trackedEntityId`: the last tie-break. */
  id?: string;
  trackedEntityId?: string;
  readableId?: string | null;
  expirationDate?: string | null;
  createdAt?: string | null;
  projectId?: string | null;
};

/** Where a lot stands in the pick order: its stripe first, then its key. */
type PickOrderRank = { stripe: number; key: string | null };

// String compare treating null/empty as "largest" (sorts last on ASC).
function cmpNullable(
  a: string | null | undefined,
  b: string | null | undefined
) {
  const av = a ?? "";
  const bv = b ?? "";
  if (av === bv) return 0;
  if (av === "") return 1;
  if (bv === "") return -1;
  return av < bv ? -1 : 1;
}

/**
 * The one ranking every caller uses.
 *
 * - The stripe ranks first, in draw order (`stripes`: the job's project, then
 *   common stock), so a project job draws its own stock first.
 * - Default and FEFO then rank by expiry date. FIFO and LIFO rank by the
 *   oldest available ancestor of a split, so a part of
 *   a batch split off by a stock transfer keeps its batch's age.
 *
 * @param lots - Every lot that will be ranked, so split batches find their oldest part.
 */
function pickOrderRanker(
  lots: readonly RankableLot[],
  sortMethod: PickMethodSortMethod,
  stripes?: readonly (string | null)[]
): (lot: RankableLot) => PickOrderRank {
  const byCreated = sortMethod === "FIFO" || sortMethod === "LIFO";
  const byId = new Map<string, RankableLot>();
  if (byCreated) {
    for (const lot of lots) {
      const id = lot.trackedEntityId ?? lot.id;
      if (id) byId.set(id, lot);
    }
  }
  const age = (lot: RankableLot) => {
    // The same printed number can be used on unrelated receipts.
    if (!lot.splitFromEntityId) return lot.createdAt;
    let current = lot;
    const seen = new Set<string>();
    while (current.splitFromEntityId && !seen.has(current.splitFromEntityId)) {
      seen.add(current.splitFromEntityId);
      const parent = byId.get(current.splitFromEntityId);
      if (!parent) break;
      current = parent;
    }
    return current.createdAt ?? lot.createdAt;
  };
  return (lot) => {
    const stripe = stripes ? stripes.indexOf(lot.projectId ?? null) : 0;
    const key = byCreated ? age(lot) : lot.expirationDate;
    return {
      stripe: stripe === -1 ? (stripes?.length ?? 0) : stripe,
      key: key || null
    };
  };
}

/**
 * Compare two ranks. Lots in one stripe with the same key are equal. A null
 * key ranks last under every method; LIFO reverses the order of the keys.
 */
function comparePickOrder(
  a: PickOrderRank,
  b: PickOrderRank,
  sortMethod: PickMethodSortMethod
): number {
  if (a.stripe !== b.stripe) return a.stripe - b.stripe;
  if (a.key === b.key) return 0;
  if (a.key === null) return 1;
  if (b.key === null) return -1;
  const order = a.key < b.key ? -1 : 1;
  return sortMethod === "LIFO" ? -order : order;
}

/**
 * Order lots by the item's pick method (`pickOrderRanker`). Sorted here, not
 * by the RPC's ORDER BY: a `LANGUAGE sql` set-returning function is inlined by
 * the planner, and its ordering does not survive through PostgREST or Kysely.
 * Pure; the input is not changed.
 */
export function sortLotsByPickMethod<T extends RankableLot>(
  lots: readonly T[],
  sortMethod: PickMethodSortMethod,
  stripes?: readonly (string | null)[]
): T[] {
  const rank = pickOrderRanker(lots, sortMethod, stripes);
  // Equal ranks fall back to the oldest lot first, then the lot id, so every
  // caller ranks the same lots the same way whatever order it read them in.
  return [...lots].sort(
    (a, b) =>
      comparePickOrder(rank(a), rank(b), sortMethod) ||
      cmpNullable(a.createdAt, b.createdAt) ||
      cmpNullable(a.trackedEntityId ?? a.id, b.trackedEntityId ?? b.id)
  );
}

/**
 * Greedily fill `quantity` from an ordered pool of available lots (the pool must
 * already be in pick order — FEFO/FIFO/LIFO). Takes `min(lot on-hand, remaining)`
 * from each lot, spilling to the next when one is exhausted, and stops once the
 * quantity is covered. Never suggests more than a lot's on-hand. Pure + total.
 */
export function greedyFillAllocation(
  pool: Array<{
    trackedEntityId: string;
    readableId: string | null;
    availableQuantity: number;
    expirationDate?: string | null;
    storageUnitId?: string | null;
    storageUnitName?: string | null;
  }>,
  quantity: number
): SuggestedAllocationLot[] {
  const picks: SuggestedAllocationLot[] = [];
  // Round at each step so a spilled remainder is a clean 5dp quantity: filling
  // 1 from a 0.98 lot leaves round(1 - 0.98) = 0.02, not 0.020000000000000018,
  // and the last lot's take is that exact 0.02.
  let remaining = round(quantity);
  for (const lot of pool) {
    if (remaining <= 0) break;
    const available = Number(lot.availableQuantity ?? 0);
    if (available <= 0) continue;
    const take = Math.min(available, remaining);
    picks.push({
      trackedEntityId: lot.trackedEntityId,
      readableId: lot.readableId,
      quantity: take,
      expirationDate: lot.expirationDate ?? null,
      storageUnitId: lot.storageUnitId ?? null,
      storageUnitName: lot.storageUnitName ?? null
    });
    remaining = round(remaining - take);
  }
  return picks;
}

/** Drop the lots whose expiry date is before `today` (YYYY-MM-DD). */
export function unexpiredLots<T extends { expirationDate: string | null }>(
  lots: T[],
  today: string
): T[] {
  return lots.filter(
    (lot) => !lot.expirationDate || lot.expirationDate >= today
  );
}
