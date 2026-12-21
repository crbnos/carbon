// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { round } from "./precision.ts";
import { consumableInWholeAssemblies } from "./supersession-pick.ts";

export type LinesideClaim = {
  jobId: string;
  jobMaterialId: string;
  staged: number;
};

export function linesideCredit(args: {
  onHand: number;
  claims: LinesideClaim[];
  consumedByJob: Map<string, number>;
  jobId: string;
  jobMaterialId: string;
}): { own: number; unclaimed: number } {
  const { claims, consumedByJob, jobId, jobMaterialId } = args;
  const stagedByJob = new Map<string, number>();
  let ownStaged = 0;
  for (const claim of claims) {
    const staged = Math.max(0, claim.staged);
    stagedByJob.set(claim.jobId, (stagedByJob.get(claim.jobId) ?? 0) + staged);
    if (claim.jobMaterialId === jobMaterialId) ownStaged += staged;
  }
  let claimed = 0;
  for (const [job, staged] of stagedByJob) {
    claimed += Math.max(0, staged - (consumedByJob.get(job) ?? 0));
  }
  const own = Math.max(0, ownStaged - (consumedByJob.get(jobId) ?? 0));
  const unclaimed = Math.max(0, Math.max(0, args.onHand) - claimed);
  return { own, unclaimed };
}

export type PickedBudget = {
  itemId: string;
  /**
   * The stock stripe the budget holds (Projects Phase 2a): a project id, or
   * null for common stock. Consumption out of the budget books this stripe.
   */
  projectId: string | null;
  factor: number;
  storageUnitId: string | null;
  sharedStorageUnitId: string | null;
  own: number;
  unclaimed: number;
  available: number;
  isInventory: boolean;
  isPredecessor: boolean;
};

export type Take = {
  budget: PickedBudget;
  quantity: number;
  fromOwn: number;
  fromShared: number;
};

export type SharedTakes = Map<string, number>;

export function sharedTakeKey(
  itemId: string,
  storageUnitId: string | null,
  projectId: string | null = null
) {
  return `${itemId}\u0000${storageUnitId ?? ""}\u0000${projectId ?? ""}`;
}

export function recordSharedTakes(takenShared: SharedTakes, takes: Take[]) {
  for (const take of takes) {
    if (take.fromShared <= 0) continue;
    const key = sharedTakeKey(
      take.budget.itemId,
      take.budget.sharedStorageUnitId,
      take.budget.projectId
    );
    takenShared.set(key, (takenShared.get(key) ?? 0) + take.fromShared);
  }
}

export function splitTakeByBin(
  take: Take
): { storageUnitId: string | null; quantity: number }[] {
  const { budget, fromOwn, fromShared } = take;
  if (
    fromShared <= 0 ||
    fromOwn <= 0 ||
    budget.storageUnitId === budget.sharedStorageUnitId
  ) {
    return [
      {
        storageUnitId:
          fromOwn > 0 ? budget.storageUnitId : budget.sharedStorageUnitId,
        quantity: take.quantity
      }
    ];
  }
  return [
    { storageUnitId: budget.storageUnitId, quantity: fromOwn },
    { storageUnitId: budget.sharedStorageUnitId, quantity: fromShared }
  ];
}

/** An item's untracked on-hand in one bin (`null`: no storage unit) and
 *  stripe (`projectId` null or absent: common stock). */
export type BinStock = {
  storageUnitId: string | null;
  projectId?: string | null;
  nettable: boolean;
  /**
   * An active, non-nettable unit that is not lineside: a quarantine, MRB or
   * rejected area. A guess for consumption never takes from it; a draw of
   * nonconforming or returned stock looks there first (`planHeldStockDraw`).
   */
  held?: boolean;
  /**
   * An open inspection lot holds untracked stock in this unit
   * (`getUntrackedBinStock` with `inspectionHolds`): `quantity` is already
   * net of it, and a draw must not take the unit below it, or the hold guard
   * refuses the posting (`keepInspectionHeldStock`).
   */
  inspectionHeld?: boolean;
  /** What those lots hold here, already taken off `quantity`. */
  inspectionHeldQuantity?: number;
  /** A work center's lineside unit, or a child of one: stock already picked. */
  lineside?: boolean;
  quantity: number;
};

export type StripedBinDraw = {
  storageUnitId: string | null;
  projectId: string | null;
  quantity: number;
};

// Each candidate bin's on-hand: nettable bins and no storage unit, and the
// preferred bin even when it is non-nettable, since someone named it.
function candidateOnHand(
  bins: readonly BinStock[],
  preferred: string | null
): Map<string | null, number> {
  const onHand = new Map<string | null, number>();
  for (const bin of bins) {
    if (bin.storageUnitId !== null && !bin.nettable) {
      if (bin.storageUnitId !== preferred) continue;
    }
    onHand.set(
      bin.storageUnitId,
      (onHand.get(bin.storageUnitId) ?? 0) + bin.quantity
    );
  }
  return onHand;
}

// The bins holding stock, fullest first (no storage unit sorts as "").
function fullestFirst(
  onHand: Map<string | null, number>
): [string | null, number][] {
  return [...onHand.entries()]
    .filter(([, qty]) => round(qty) > 0)
    .sort(([a, qa], [b, qb]) => qb - qa || (a ?? "").localeCompare(b ?? ""));
}

// With no bin chosen, no storage unit is a candidate like any other.
function drawOrder(
  bins: readonly BinStock[],
  preferred: string | null
): [string | null, number][] {
  const onHand = candidateOnHand(bins, preferred);
  if (preferred === null) return fullestFirst(onHand);
  const preferredOnHand = onHand.get(preferred) ?? 0;
  onHand.delete(preferred);
  return [[preferred, preferredOnHand], ...fullestFirst(onHand)];
}

/**
 * Where an untracked draw comes from when no bin rule (strict backflush)
 * decides it: the demand's project stock in every bin, then common stock.
 * Within a stripe the preferred bin (used even when non-nettable, since someone
 * named it) gives what it holds, then the nettable bins and no storage unit,
 * fullest first. A shortfall goes to the last stripe, on the preferred bin,
 * else the first bin drawn, else no storage unit.
 */
export function planStripedUntrackedDraw(args: {
  bins: readonly BinStock[];
  stripes: readonly (string | null)[];
  preferredStorageUnitId: string | null;
  quantity: number;
}): StripedBinDraw[] {
  const { preferredStorageUnitId: preferred } = args;
  const stripes = args.stripes.length > 0 ? args.stripes : [null];
  let left = round(args.quantity);
  if (left <= 0) return [];

  const draws: StripedBinDraw[] = [];
  for (const stripe of stripes) {
    if (left <= 0) break;
    const stripeBins = args.bins.filter(
      (bin) => (bin.projectId ?? null) === stripe
    );
    for (const [storageUnitId, available] of drawOrder(stripeBins, preferred)) {
      if (left <= 0) break;
      const take = round(Math.min(left, Math.max(0, available)));
      if (take <= 0) continue;
      draws.push({ storageUnitId, projectId: stripe, quantity: take });
      left = round(left - take);
    }
  }

  if (left > 0) {
    const shortStripe = stripes[stripes.length - 1] ?? null;
    const shortBin = preferred ?? draws[0]?.storageUnitId ?? null;
    const existing = draws.find(
      (d) => d.storageUnitId === shortBin && d.projectId === shortStripe
    );
    if (existing) existing.quantity = round(existing.quantity + left);
    else
      draws.push({
        storageUnitId: shortBin,
        projectId: shortStripe,
        quantity: left
      });
  }
  return draws;
}

/**
 * Where a draw of nonconforming or returned untracked stock comes from when no
 * bin was chosen: an NCR's Scrap or Return to Supplier, a return shipment.
 * That stock usually sits where it was set aside, so, unlike a consumption
 * guess, held units (quarantine, MRB, rejected) are candidates and come first:
 * the preferred bin, then held units, then nettable units and no storage unit,
 * each fullest first. Lineside and inactive units are never drawn. A shortfall
 * goes to the preferred bin, else the first bin drawn, else no storage unit.
 * One stripe: these draws take one owner's stock.
 */
export function planHeldStockDraw(args: {
  bins: readonly BinStock[];
  preferredStorageUnitId: string | null;
  quantity: number;
}): { storageUnitId: string | null; quantity: number }[] {
  let left = round(args.quantity);
  if (left <= 0) return [];
  const draws: { storageUnitId: string | null; quantity: number }[] = [];
  for (const [storageUnitId, available] of heldDrawOrder(
    args.bins,
    args.preferredStorageUnitId
  )) {
    if (left <= 0) break;
    const take = round(Math.min(left, Math.max(0, available)));
    if (take <= 0) continue;
    draws.push({ storageUnitId, quantity: take });
    left = round(left - take);
  }
  if (left > 0) {
    const shortBin =
      args.preferredStorageUnitId ?? draws[0]?.storageUnitId ?? null;
    const existing = draws.find((d) => d.storageUnitId === shortBin);
    if (existing) existing.quantity = round(existing.quantity + left);
    else draws.push({ storageUnitId: shortBin, quantity: left });
  }
  return draws;
}

/**
 * The one bin a return shipment line should name, by `planHeldStockDraw`'s
 * order: the first candidate that holds `quantity`, else the first with any
 * stock, else the preferred bin (null: no storage unit).
 */
export function chooseHeldStockBin(args: {
  bins: readonly BinStock[];
  preferredStorageUnitId: string | null;
  quantity: number;
}): string | null {
  const order = heldDrawOrder(args.bins, args.preferredStorageUnitId).filter(
    ([, qty]) => round(qty) > 0
  );
  const need = round(args.quantity);
  const covering = order.find(([, qty]) => round(qty) >= need);
  const chosen = covering ?? order[0];
  return chosen ? chosen[0] : args.preferredStorageUnitId;
}

function heldDrawOrder(
  bins: readonly BinStock[],
  preferred: string | null
): [string | null, number][] {
  const held = new Map<string | null, number>();
  const rest = new Map<string | null, number>();
  let preferredOnHand: number | null = null;
  for (const bin of bins) {
    if (bin.storageUnitId !== null && bin.storageUnitId === preferred) {
      preferredOnHand = (preferredOnHand ?? 0) + bin.quantity;
      continue;
    }
    const target = bin.held ? held : bin.nettable ? rest : null;
    if (!target) continue;
    target.set(
      bin.storageUnitId,
      (target.get(bin.storageUnitId) ?? 0) + bin.quantity
    );
  }
  return [
    ...(preferred !== null && preferredOnHand !== null
      ? ([[preferred, preferredOnHand]] as [string | null, number][])
      : []),
    ...fullestFirst(held),
    ...fullestFirst(rest)
  ];
}

/**
 * Moves what a planned draw takes beyond a unit's free stock to no storage
 * unit, for a unit an open inspection lot holds stock in. A planner puts a
 * real shortfall on the preferred or first bin drawn; on such a unit that
 * would take the lot's own stock, and the hold guard would refuse the whole
 * posting. Other bins keep their shortfall.
 */
export function keepInspectionHeldStock<
  T extends {
    storageUnitId: string | null;
    projectId?: string | null;
    quantity: number;
  }
>(draws: readonly T[], bins: readonly BinStock[]): T[] {
  const free = (draw: T) =>
    bins
      .filter(
        (bin) =>
          bin.storageUnitId === draw.storageUnitId &&
          (bin.projectId ?? null) === (draw.projectId ?? null)
      )
      .reduce((sum, bin) => sum + Math.max(0, bin.quantity), 0);
  const held = (draw: T) =>
    draw.storageUnitId !== null &&
    bins.some(
      (bin) => bin.storageUnitId === draw.storageUnitId && bin.inspectionHeld
    );
  const out: T[] = [];
  for (const draw of draws) {
    if (!held(draw)) {
      out.push(draw);
      continue;
    }
    const take = round(Math.min(draw.quantity, free(draw)));
    const excess = round(draw.quantity - take);
    if (take > 0) out.push({ ...draw, quantity: take });
    if (excess <= 0) continue;
    const noBin = out.find(
      (d) =>
        d.storageUnitId === null &&
        (d.projectId ?? null) === (draw.projectId ?? null)
    );
    if (noBin) noBin.quantity = round(noBin.quantity + excess);
    else out.push({ ...draw, storageUnitId: null, quantity: excess });
  }
  return out;
}

/**
 * Where a return of drawn stock goes back to: the bins (and stripes) the
 * document's rows drew from, the newest draw first, each up to what it still
 * has out (its draws less its returns). What no bin has out goes to
 * `fallback`. With `stripe`, every return books that one stripe and the rows
 * are netted per bin only. `order` is the row's recency (its `entryNumber`).
 */
export function planReturnToDrawnBins(args: {
  rows: readonly {
    storageUnitId: string | null;
    projectId?: string | null;
    quantity: number;
    order: number;
  }[];
  quantity: number;
  fallback: { storageUnitId: string | null; projectId: string | null };
  stripe?: string | null;
}): StripedBinDraw[] {
  const oneStripe = args.stripe !== undefined;
  const keyOf = (bin: string | null, stripe: string | null) =>
    `${bin ?? ""}\u0000${oneStripe ? "" : (stripe ?? "")}`;
  const bins = new Map<
    string,
    {
      storageUnitId: string | null;
      projectId: string | null;
      out: number;
      latest: number;
    }
  >();
  for (const row of args.rows) {
    const projectId = oneStripe
      ? (args.stripe ?? null)
      : (row.projectId ?? null);
    const k = keyOf(row.storageUnitId, projectId);
    const bin = bins.get(k) ?? {
      storageUnitId: row.storageUnitId,
      projectId,
      out: 0,
      latest: -Infinity
    };
    bin.out = round(bin.out - row.quantity);
    if (row.quantity < 0) bin.latest = Math.max(bin.latest, row.order);
    bins.set(k, bin);
  }
  let left = round(args.quantity);
  const returns: StripedBinDraw[] = [];
  for (const bin of [...bins.values()].sort((a, b) => b.latest - a.latest)) {
    if (left <= 0) break;
    const take = round(Math.min(left, bin.out));
    if (take <= 0) continue;
    returns.push({
      storageUnitId: bin.storageUnitId,
      projectId: bin.projectId,
      quantity: take
    });
    left = round(left - take);
  }
  if (left > 0) {
    const fallback = {
      storageUnitId: args.fallback.storageUnitId,
      projectId: oneStripe ? (args.stripe ?? null) : args.fallback.projectId
    };
    const same = returns.find(
      (r) =>
        r.storageUnitId === fallback.storageUnitId &&
        r.projectId === fallback.projectId
    );
    if (same) same.quantity = round(same.quantity + left);
    else returns.push({ ...fallback, quantity: left });
  }
  return returns;
}

/** The advisory lock key of untracked draws of one item at one location
 *  (`lockUntrackedDraws`); SQL `backflush_job_materials` builds the same key. */
export function untrackedDrawLockKey(
  companyId: string,
  locationId: string,
  itemId: string
): string {
  return `untracked-draw:${companyId}:${locationId}:${itemId}`;
}

/**
 * The one bin a document line that ships untracked stock should name, such as
 * a shipment line. The preferred bin when it holds `quantity`, else the
 * fullest bin that holds it, else the fullest bin with any stock, else the
 * preferred bin. The candidates are the ones `planStripedUntrackedDraw`
 * guesses from. Returns null for no storage unit.
 */
export function chooseSourceBin(args: {
  bins: readonly BinStock[];
  preferredStorageUnitId: string | null;
  quantity: number;
}): string | null {
  const { preferredStorageUnitId: preferred } = args;
  const onHand = candidateOnHand(args.bins, preferred);
  const need = round(args.quantity);
  if (round(onHand.get(preferred) ?? 0) >= need) return preferred;
  const stocked = fullestFirst(onHand);
  const covering = stocked.find(([, qty]) => round(qty) >= need);
  // A chosen bin may be no storage unit (`null`): only no candidate at all
  // falls back to the preferred bin.
  const chosen = covering ?? stocked[0];
  return chosen ? chosen[0] : preferred;
}

export function orderOldFirst(
  budgets: PickedBudget[],
  lineItemId: string
): PickedBudget[] {
  const rank = (b: PickedBudget) =>
    b.isPredecessor ? 0 : b.itemId === lineItemId ? 1 : 2;
  // Within one item, project stock before common stock: the same order a
  // project demand draws its stripes in.
  const stripeRank = (b: PickedBudget) => (b.projectId === null ? 1 : 0);
  return [...budgets].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      a.itemId.localeCompare(b.itemId) ||
      stripeRank(a) - stripeRank(b)
  );
}

export function allocateAcrossBudgets(
  quantity: number,
  budgets: PickedBudget[],
  perAssembly = 0
): { takes: Take[]; remaining: number } {
  const takes: Take[] = [];
  let remaining = quantity;
  for (const budget of budgets) {
    if (remaining <= 0) break;
    if (budget.available <= 0 || budget.factor <= 0) continue;
    const usable =
      budget.isPredecessor && perAssembly > 0
        ? consumableInWholeAssemblies(
            budget.available,
            perAssembly * budget.factor
          )
        : budget.available;
    const take = Math.min(remaining * budget.factor, usable);
    if (take <= 0) continue;
    const fromOwn = Math.min(take, Math.max(0, budget.own));
    takes.push({ budget, quantity: take, fromOwn, fromShared: take - fromOwn });
    remaining -= take / budget.factor;
  }
  return { takes, remaining: Math.max(0, remaining) };
}

type Rule = {
  itemId: string;
  successorItemId: string | null;
  conversionFactor: number;
};

export function pickFactor(
  material: {
    itemId: string;
    substitutedFromItemId?: string | null;
    substitutionFactor?: number | string | null;
  },
  pickedItemId: string,
  ruleByItem: Map<string, Rule>
): number {
  if (pickedItemId === material.itemId) return 1;
  const lineRule = ruleByItem.get(material.itemId);
  if (lineRule?.successorItemId === pickedItemId)
    return lineRule.conversionFactor;
  const pickedRule = ruleByItem.get(pickedItemId);
  if (pickedRule?.successorItemId === material.itemId) {
    return 1 / pickedRule.conversionFactor;
  }
  const sf = Number(material.substitutionFactor ?? 0);
  if (pickedItemId === material.substitutedFromItemId && sf > 0) return 1 / sf;
  return 1;
}

type Trx = any;

export async function getOperationLinesideBin(
  trx: Trx,
  args: { jobOperationId: string | null | undefined; companyId: string }
): Promise<string | null> {
  if (!args.jobOperationId) return null;
  const operation: { workCenterId: string | null } | undefined = await trx
    .selectFrom("jobOperation")
    .select(["workCenterId"])
    .where("id", "=", args.jobOperationId)
    .executeTakeFirst();
  if (!operation?.workCenterId) return null;
  const bin: { id: string } | undefined = await trx
    .selectFrom("storageUnit")
    .select(["id"])
    .where("workCenterId", "=", operation.workCenterId)
    .where("companyId", "=", args.companyId)
    .orderBy("isWorkCenterDefault", "desc")
    .orderBy("createdAt", "asc")
    .executeTakeFirst();
  return bin?.id ?? null;
}

/** A stock stripe: a project id, or null for common stock. */
type Stripe = string | null;

const stripeOf = (projectId: string | null | undefined): string =>
  projectId ?? "";

/** A key per (item, stripe), '' for common stock. */
const itemStripeKey = (itemId: string, projectId: string | null | undefined) =>
  `${itemId}\u0000${stripeOf(projectId)}`;

/** A Kysely filter: the row's projectId is one of `stripes`. */
function inStripes(eb: Trx, column: string, stripes: readonly Stripe[]) {
  const projectIds = stripes.filter((s): s is string => s !== null);
  const filters: unknown[] = [];
  if (stripes.includes(null)) filters.push(eb(column, "is", null));
  if (projectIds.length > 0) filters.push(eb(column, "in", projectIds));
  if (filters.length === 0) return eb.val(false);
  return eb.or(filters);
}

/**
 * Lineside credit per (item, stripe) for every stripe in `stripes`: each
 * stripe's own on-hand, claims and consumption, as `linesideCredit` defines
 * them. A job draws the lineside stock of its own stripes only.
 */
async function getLinesideCredits(
  trx: Trx,
  args: {
    itemIds: string[];
    storageUnitId: string;
    locationId: string;
    companyId: string;
    jobId: string;
    jobMaterialId: string;
    stripes: readonly Stripe[];
  }
): Promise<Map<string, { own: number; unclaimed: number }>> {
  const { itemIds, storageUnitId, locationId, companyId, stripes } = args;
  const [onHand, lines, consumed] = await Promise.all([
    trx
      .selectFrom("itemLedger")
      .select([
        "itemId",
        "projectId",
        (eb: Trx) => eb.fn.sum("quantity").as("quantity")
      ])
      .where("companyId", "=", companyId)
      .where("storageUnitId", "=", storageUnitId)
      .where("itemId", "in", itemIds)
      .where((eb: Trx) => inStripes(eb, "projectId", stripes))
      .groupBy(["itemId", "projectId"])
      .execute() as Promise<
      {
        itemId: string;
        projectId: string | null;
        quantity: number | string | null;
      }[]
    >,
    trx
      .selectFrom("pickingListLine as pll")
      .innerJoin("pickingList as pl", "pl.id", "pll.pickingListId")
      .innerJoin("job as j", "j.id", "pll.jobId")
      .select([
        "pll.jobId",
        "pll.jobMaterialId",
        "pll.itemId",
        "pll.projectId",
        "pll.quantityPicked",
        "pll.quantityReturned"
      ])
      .where("pll.companyId", "=", companyId)
      .where("pll.toStorageUnitId", "=", storageUnitId)
      .where("pll.itemId", "in", itemIds)
      .where("pll.status", "<>", "Cancelled")
      .where("pl.status", "<>", "Cancelled")
      .where("j.status", "in", ["Planned", "Ready", "In Progress", "Paused"])
      .where((eb: Trx) => inStripes(eb, "pll.projectId", stripes))
      .execute() as Promise<
      {
        jobId: string;
        jobMaterialId: string;
        itemId: string;
        projectId: string | null;
        quantityPicked: number | string | null;
        quantityReturned: number | string | null;
      }[]
    >,
    trx
      .selectFrom("itemLedger")
      .select([
        "itemId",
        "documentId",
        "projectId",
        (eb: Trx) => eb.fn.sum("quantity").as("quantity")
      ])
      .where("companyId", "=", companyId)
      .where("locationId", "=", locationId)
      .where("storageUnitId", "=", storageUnitId)
      .where("documentType", "=", "Job Consumption")
      .where("itemId", "in", itemIds)
      .where((eb: Trx) => inStripes(eb, "projectId", stripes))
      .groupBy(["itemId", "documentId", "projectId"])
      .execute() as Promise<
      {
        itemId: string;
        documentId: string | null;
        projectId: string | null;
        quantity: number | string | null;
      }[]
    >
  ]);
  const onHandByKey = new Map(
    onHand.map((r) => [
      itemStripeKey(r.itemId, r.projectId),
      Number(r.quantity ?? 0)
    ])
  );
  const credits = new Map<string, { own: number; unclaimed: number }>();
  for (const itemId of itemIds) {
    for (const stripe of stripes) {
      const key = itemStripeKey(itemId, stripe);
      const consumedByJob = new Map<string, number>();
      for (const row of consumed) {
        if (row.itemId !== itemId || !row.documentId) continue;
        if (stripeOf(row.projectId) !== stripeOf(stripe)) continue;
        consumedByJob.set(
          row.documentId,
          Math.max(0, -Number(row.quantity ?? 0))
        );
      }
      credits.set(
        key,
        linesideCredit({
          onHand: onHandByKey.get(key) ?? 0,
          claims: lines
            .filter(
              (l) =>
                l.itemId === itemId &&
                stripeOf(l.projectId) === stripeOf(stripe)
            )
            .map((l) => ({
              jobId: l.jobId,
              jobMaterialId: l.jobMaterialId,
              staged:
                Number(l.quantityPicked ?? 0) - Number(l.quantityReturned ?? 0)
            })),
          consumedByJob,
          jobId: args.jobId,
          jobMaterialId: args.jobMaterialId
        })
      );
    }
  }
  return credits;
}

/**
 * The budgets a material may consume, one per (item, stripe). `own` is the
 * material's own live picks of that stripe; `unclaimed` is what sits at the
 * operation's lineside bin in that stripe that no live job's pick claims.
 * `stripes` is the job's stripe set (project stock first, then common); it
 * bounds the shared pool only, since a material's own pick drew from its
 * job's stripes already. Common stock only when omitted.
 */
export async function getPickedBudgets(
  trx: Trx,
  args: {
    material: {
      id: string;
      itemId: string;
      jobId: string;
      substitutedFromItemId?: string | null;
      substitutionFactor?: number | string | null;
    };
    locationId: string;
    companyId: string;
    opStorageUnitId?: string | null;
    takenShared?: SharedTakes;
    stripes?: readonly Stripe[];
  }
): Promise<PickedBudget[]> {
  const { material, locationId, companyId, opStorageUnitId, takenShared } =
    args;
  const stripes: readonly Stripe[] =
    args.stripes && args.stripes.length > 0 ? args.stripes : [null];

  const lines: {
    itemId: string;
    projectId: string | null;
    quantityPicked: number | string | null;
    quantityReturned: number | string | null;
    toStorageUnitId: string | null;
  }[] = await trx
    .selectFrom("pickingListLine as pll")
    .innerJoin("pickingList as pl", "pl.id", "pll.pickingListId")
    .where("pll.jobMaterialId", "=", material.id)
    .where("pll.companyId", "=", companyId)
    .where("pll.status", "<>", "Cancelled")
    .where("pl.status", "<>", "Cancelled")
    .select([
      "pll.itemId",
      "pll.projectId",
      "pll.quantityPicked",
      "pll.quantityReturned",
      "pll.toStorageUnitId"
    ])
    .execute();

  // Staged per (item, stripe): a pick line moved the stripe it drew.
  const stagedByKey = new Map<string, number>();
  const binByKey = new Map<string, Map<string, number>>();
  const stagedItemIds = new Set<string>();
  const ownStripes = new Map<string, Stripe>();
  for (const line of lines) {
    const staged = Math.max(
      0,
      Number(line.quantityPicked ?? 0) - Number(line.quantityReturned ?? 0)
    );
    if (staged <= 0) continue;
    const key = itemStripeKey(line.itemId, line.projectId);
    stagedItemIds.add(line.itemId);
    ownStripes.set(key, line.projectId ?? null);
    stagedByKey.set(key, (stagedByKey.get(key) ?? 0) + staged);
    if (line.toStorageUnitId) {
      const bins = binByKey.get(key) ?? new Map<string, number>();
      bins.set(
        line.toStorageUnitId,
        (bins.get(line.toStorageUnitId) ?? 0) + staged
      );
      binByKey.set(key, bins);
    }
  }
  const seed = [
    ...new Set(
      [
        material.itemId,
        material.substitutedFromItemId ?? null,
        ...stagedItemIds
      ].filter((id): id is string => !!id)
    )
  ];
  const rules: {
    itemId: string;
    successorItemId: string | null;
    conversionFactor: number | string | null;
  }[] = await trx
    .selectFrom("itemSupersession")
    .select(["itemId", "successorItemId", "conversionFactor"])
    .where("companyId", "=", companyId)
    .where((eb: Trx) =>
      eb.or([eb("itemId", "in", seed), eb("successorItemId", "in", seed)])
    )
    .execute();
  const related = new Set(seed);
  for (const r of rules) {
    if (r.successorItemId === material.itemId) related.add(r.itemId);
    if (r.itemId === material.itemId && r.successorItemId)
      related.add(r.successorItemId);
  }
  const relatedIds = [...related];

  const credits = opStorageUnitId
    ? await getLinesideCredits(trx, {
        itemIds: relatedIds,
        storageUnitId: opStorageUnitId,
        locationId,
        companyId,
        jobId: material.jobId,
        jobMaterialId: material.id,
        stripes
      })
    : new Map<string, { own: number; unclaimed: number }>();

  // One budget per (item, stripe) that holds a live pick or unclaimed stock.
  const candidates: { itemId: string; projectId: Stripe }[] = [];
  const seen = new Set<string>();
  const addCandidate = (itemId: string, projectId: Stripe) => {
    const key = itemStripeKey(itemId, projectId);
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ itemId, projectId });
  };
  for (const itemId of relatedIds) {
    for (const [key, projectId] of ownStripes) {
      if (key === itemStripeKey(itemId, projectId)) {
        addCandidate(itemId, projectId);
      }
    }
    for (const stripe of stripes) {
      if ((credits.get(itemStripeKey(itemId, stripe))?.unclaimed ?? 0) > 0) {
        addCandidate(itemId, stripe);
      }
    }
  }
  if (candidates.length === 0) return [];
  const pickedItemIds = [...new Set(candidates.map((c) => c.itemId))];
  const involved = relatedIds;

  const [consumed, items] = await Promise.all([
    trx
      .selectFrom("itemLedger")
      .select([
        "itemId",
        "projectId",
        (eb: Trx) => eb.fn.sum("quantity").as("quantity")
      ])
      .where("documentType", "=", "Job Consumption")
      .where("documentId", "=", material.jobId)
      .where("locationId", "=", locationId)
      .where("companyId", "=", companyId)
      .where("itemId", "in", pickedItemIds)
      .groupBy(["itemId", "projectId"])
      .execute() as Promise<
      {
        itemId: string;
        projectId: string | null;
        quantity: number | string | null;
      }[]
    >,
    trx
      .selectFrom("item")
      .select(["id", "itemTrackingType"])
      .where("id", "in", pickedItemIds)
      .execute() as Promise<{ id: string; itemTrackingType: string | null }[]>
  ]);

  const consumedByKey = new Map(
    consumed.map((c) => [
      itemStripeKey(c.itemId, c.projectId),
      Math.max(0, -Number(c.quantity ?? 0))
    ])
  );
  const ruleByItem = new Map<string, Rule>(
    rules.map((r) => [
      r.itemId,
      {
        itemId: r.itemId,
        successorItemId: r.successorItemId,
        conversionFactor: Number(r.conversionFactor ?? 1) || 1
      }
    ])
  );
  const trackingByItem = new Map(items.map((i) => [i.id, i.itemTrackingType]));
  const involvedSet = new Set(involved);

  return candidates.map(({ itemId, projectId }) => {
    const key = itemStripeKey(itemId, projectId);
    const bins = binByKey.get(key);
    const storageUnitId =
      (bins
        ? [...bins.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
        : undefined) ??
      opStorageUnitId ??
      null;
    const successor = ruleByItem.get(itemId)?.successorItemId;
    const own = Math.max(
      0,
      (stagedByKey.get(key) ?? 0) - (consumedByKey.get(key) ?? 0)
    );
    const sharedStorageUnitId = opStorageUnitId ?? null;
    const unclaimed = Math.max(
      0,
      (credits.get(key)?.unclaimed ?? 0) -
        (takenShared?.get(
          sharedTakeKey(itemId, sharedStorageUnitId, projectId)
        ) ?? 0)
    );
    return {
      itemId,
      projectId,
      factor: pickFactor(material, itemId, ruleByItem),
      storageUnitId,
      sharedStorageUnitId,
      own,
      unclaimed,
      available: own + unclaimed,
      isInventory: trackingByItem.get(itemId) === "Inventory",
      isPredecessor:
        !!successor && successor !== itemId && involvedSet.has(successor)
    };
  });
}
