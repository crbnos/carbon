// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Pure MRP engine functions shared by MRP (@carbon/planning) and get-method.

import {
  allocateCommonSurplus,
  type SegmentQuantity,
  trueSurplusByPeriod
} from "./mrp-netting-sequence.ts";
import { RoundingMode, round, scrapAllowance } from "./precision.ts";
import {
  consumableInWholeAssemblies,
  type Redirect
} from "./supersession-pick.ts";

export type MethodType =
  | "Make to Order"
  | "Pull from Inventory"
  | "Purchase to Order";

export type ReplenishmentSystem = "Buy" | "Make" | "Buy and Make";

export type BomChild = {
  itemId: string;
  quantity: number;
  methodType: MethodType;
  // Set when this child was substituted by supersession (the original/old item).
  redirectedFromItemId?: string;
};

type DemandContributorBase = {
  parentItemId: string;
  quantity: number;
  // The netting segment of the demand ('' is common, the default).
  segmentId?: string;
  // The discontinued part this demand was redirected from, if any.
  redirectedFromItemId?: string;
  perAssemblyQuantity?: number;
  // Projects Phase 3: the member project and element a group segment's
  // demand is for, and the date it is needed (YYYY-MM-DD). A child
  // contributor copies them from its parent contributor.
  projectId?: string;
  projectElementId?: string;
  needDate?: string;
};

export type DemandContributor =
  | (DemandContributorBase & {
      sourceType: "Job Material";
      jobId: string;
    })
  | (DemandContributorBase & {
      sourceType: "Sales Order";
      salesOrderLineId: string;
    })
  | (DemandContributorBase & {
      sourceType: "Demand Projection";
      demandProjectionId: string;
    })
  | (DemandContributorBase & {
      sourceType: "Project Material";
      projectElementMaterialId: string;
    })
  | (DemandContributorBase & {
      // An open borrow: demand on the borrower. It writes no lineage row.
      sourceType: "Project Borrow";
      projectBorrowId: string;
    });

export type BomExplosionInput = {
  grossDemand: Map<string, number>;
  bomByItem: Map<string, BomChild[]>;
  replenishmentSystemByItem: Map<string, ReplenishmentSystem>;
  leadTimeByItem: Map<string, number>;
  periods: { id: string }[];
  onHandByLocationItem: Map<string, number>;
  jobSupplyByLocationPeriodItem: Map<string, number>;
  topLevelContributors: Map<string, DemandContributor[]>;
  consumeFirstRedirect?: Map<string, Redirect>;
  /**
   * Location-item keys (`makeLocationItemKey`, common segment) whose project
   * segments must not draw common surplus: `itemPlanning` turns
   * `allowCommonSupplyForProjects` off. Absent: every item may draw.
   */
  commonSurplusBlocked?: Set<string>;
  /**
   * Location-item keys (`makeLocationItemKey`, common segment) planned from
   * stock levels alone: their common gross demand nets nothing and reaches
   * no `planSupply`, so only a buffer policy orders for them. The demand
   * stays in `grossDemand`, and their own planned orders still explode. A
   * key `planSupply` does not plan keeps netting its demand. Absent: every
   * key nets its demand.
   */
  demandExcluded?: Set<string>;
  /** How many periods a common surplus looks ahead. Absent: every period. */
  horizonPeriods?: number;
  /**
   * The BOM before the supersession swap. Project segments explode through
   * it, because supersession applies to the common segment only. Absent:
   * every segment explodes through `bomByItem`.
   */
  segmentBomByItem?: Map<string, BomChild[]>;
  /**
   * Projects Phase 3: the planning group segments. In a group segment a
   * parent's contributors are scaled to its net requirement before they pass
   * to its children, so the children's contributors attribute only what is
   * still short. Absent: no segment is a group.
   */
  groupSegments?: ReadonlySet<string>;
  /**
   * MRP v2: plans the new supply of one common key (no Consume First
   * redirect). Called once per key, when its gross demand is complete. The
   * returned explosions replace the explosion of the raw net requirement.
   * Null runs the Phase 1 path for the key. Absent: every key runs it.
   */
  planSupply?: (args: {
    locationId: string;
    itemId: string;
    segmentId: string;
    /** Gross demand per period, complete at this level. */
    grossByPeriod: number[];
    /** Open jobs, POs and borrows per period. */
    supplyByPeriod: number[];
    onHand: number;
    /**
     * The level the engine plans the item at: its low-level code over the
     * BOM the engine levels (segment and Consume First edges included; a
     * cycle item one past the deepest clean level).
     */
    lowLevelCode: number;
  }) => PlannedSupplyResult | null;
  /**
   * MRP v2: `makeLocationItemKey` keys (common segment) with a buffer policy.
   * Each is visited at its item's level even with no gross demand, so
   * `planSupply` can plan stock-driven supply for it.
   */
  extraPlanningKeys?: string[];
  /**
   * MRP v2: the scrap rate per item. Every explosion then sizes as job
   * creation does (`computeJobQuantities`): a `planSupply` explosion already
   * holds the parent's scrap, and the raw-need path explodes the net
   * requirement plus the parent's own scrap (`scrapAllowance`). Each child
   * adds its own scrap, except a Make to Order child that is made: it is
   * exploded through the raw-need path, which adds its scrap there.
   * Absent (`getMethod`): no scrap anywhere, as in Phase 1.
   */
  scrapRateByItem?: Map<string, number>;
};

export type PlannedSupplyResult = {
  explosions: {
    /** The period the order is released in: its children are needed then. */
    releasePeriodIndex: number;
    /** The parent quantity to explode, the parent's scrap included. */
    quantity: number;
    /** The period whose demand contributors the children inherit. */
    contributorPeriodIndex: number;
  }[];
};

export type BomExplosionOutput = {
  grossDemand: Map<string, number>;
  bomDerivedDemand: Map<string, number>;
  demandContributors: Map<string, DemandContributor[]>;
  // Items on (or strictly downstream of) a BOM cycle. They are planned as leaf
  // items — no demand explodes through them — and the caller should log them.
  cycleItemIds: Set<string>;
  // What each project segment draws from the common segment's true surplus,
  // keyed by makeKey(location, period, item, segment). Planning actions turn
  // each draw into a Transfer.
  commonSurplusDraws: Map<string, number>;
};

/**
 * Composite map keys join their parts with a control character. Ids are
 * caller-supplied TEXT — bulk imports mint UUIDs with hyphens — so no printable
 * delimiter is collision-safe. Joining on "-" truncated hyphenated item ids on
 * parse and collapsed distinct (item, period) pairs into duplicate rows
 * (Postgres 21000 on the batched upsert).
 */
export const KEY_SEP = "\x1f";

/**
 * The netting segment is the last part of every key (Projects Phase 2b): ''
 * is common, a project id is a project with project stock. A key built
 * without a segment is in the common segment.
 */
export const COMMON_SEGMENT = "";

export function makeKey(
  locationId: string,
  periodId: string,
  itemId: string,
  segmentId: string = COMMON_SEGMENT
): string {
  return (
    locationId + KEY_SEP + periodId + KEY_SEP + itemId + KEY_SEP + segmentId
  );
}

export function splitKey(key: string): [string, string, string, string] {
  const parts = key.split(KEY_SEP);
  return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? COMMON_SEGMENT];
}

export function makeLocationItemKey(
  locationId: string,
  itemId: string,
  segmentId: string = COMMON_SEGMENT
): string {
  return locationId + KEY_SEP + itemId + KEY_SEP + segmentId;
}

export function splitLocationItemKey(key: string): [string, string, string] {
  const parts = key.split(KEY_SEP);
  return [parts[0]!, parts[1]!, parts[2] ?? COMMON_SEGMENT];
}

export function makeActualKey(
  itemId: string,
  locationId: string,
  periodId: string,
  sourceType: string,
  segmentId: string = COMMON_SEGMENT
): string {
  return (
    itemId +
    KEY_SEP +
    locationId +
    KEY_SEP +
    periodId +
    KEY_SEP +
    sourceType +
    KEY_SEP +
    segmentId
  );
}

export function splitActualKey(
  key: string
): [string, string, string, string, string] {
  const parts = key.split(KEY_SEP);
  return [
    parts[0]!,
    parts[1]!,
    parts[2]!,
    parts[3]!,
    parts[4] ?? COMMON_SEGMENT
  ];
}

export function effectiveReplenishment(
  repSys: ReplenishmentSystem | undefined
): "Buy" | "Make" | undefined {
  return repSys === "Buy and Make"
    ? "Buy"
    : (repSys as "Buy" | "Make" | undefined);
}

/**
 * A BOM line built inside its parent's job: Make to Order on a made item.
 * The parent's job spawns its subjob at release, so its demand is not
 * written as BOM-derived demand (it would count twice once the subjob
 * exists), and it adds its own scrap when it explodes, not here.
 */
export function isInlineProduction(
  child: Pick<BomChild, "methodType">,
  childReplenishment: ReplenishmentSystem | undefined
): boolean {
  return (
    child.methodType === "Make to Order" &&
    effectiveReplenishment(childReplenishment) === "Make"
  );
}

/**
 * What one BOM line needs for `parentQuantity` of its parent: the line's
 * quantity per parent, plus the child's scrap as job creation adds it
 * (`computeJobQuantities`) when the run has scrap rates — except on a line
 * made inline (`isInlineProduction`), whose own explosion adds it.
 */
export function childDemand(
  child: Pick<BomChild, "itemId" | "quantity">,
  parentQuantity: number,
  scrapRateByItem: ReadonlyMap<string, number> | undefined,
  inline: boolean
): number {
  const target = child.quantity * parentQuantity;
  return scrapRateByItem && !inline
    ? target + scrapAllowance(target, scrapRateByItem.get(child.itemId) ?? 0)
    : target;
}

/**
 * Low-level code = the deepest level at which an item appears in any BOM,
 * i.e. the longest root-to-item path. Computed as longest-path-in-a-DAG via
 * Kahn's topological order: each BOM edge is relaxed exactly once, O(items +
 * edges). The previous implementation enumerated every root-to-item PATH with
 * a copied visited-set per child — worst-case exponential on shared
 * subassemblies, and it silently truncated cycles, so a corrupt BOM planned
 * quietly wrong instead of being reported.
 */
export function computeLowLevelCodes(bomByItem: Map<string, BomChild[]>): {
  llc: Map<string, number>;
  cycleItemIds: Set<string>;
} {
  const indegree = new Map<string, number>();
  const nodes = new Set<string>();

  for (const [parent, children] of bomByItem) {
    nodes.add(parent);
    if (!indegree.has(parent)) indegree.set(parent, 0);
    for (const child of children) {
      nodes.add(child.itemId);
      indegree.set(child.itemId, (indegree.get(child.itemId) ?? 0) + 1);
    }
  }

  const llc = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    if ((indegree.get(n) ?? 0) === 0) {
      llc.set(n, 0);
      queue.push(n);
    }
  }

  let head = 0;
  while (head < queue.length) {
    // `head < queue.length` guarantees this is defined; the `!` satisfies
    // noUncheckedIndexedAccess under the Node typecheck (this file is now
    // Node-consumed via @carbon/database/mrp-engine).
    const item = queue[head++]!;
    const level = llc.get(item) ?? 0;
    for (const child of bomByItem.get(item) ?? []) {
      const next = level + 1;
      if (next > (llc.get(child.itemId) ?? -1)) llc.set(child.itemId, next);
      const remaining = (indegree.get(child.itemId) ?? 0) - 1;
      indegree.set(child.itemId, remaining);
      if (remaining === 0) queue.push(child.itemId);
    }
  }

  // Nodes never dequeued sit on (or strictly downstream of) a cycle — the
  // topological order cannot reach them. They get no level.
  const cycleItemIds = new Set<string>();
  if (queue.length < nodes.size) {
    for (const n of nodes) {
      if (!llc.has(n) || (indegree.get(n) ?? 0) > 0) cycleItemIds.add(n);
    }
  }

  return { llc, cycleItemIds };
}

export function explodeBom(input: BomExplosionInput): BomExplosionOutput {
  const {
    bomByItem,
    replenishmentSystemByItem,
    leadTimeByItem,
    periods,
    topLevelContributors
  } = input;

  const grossDemand = new Map(input.grossDemand);
  const onHandByLocationItem = new Map(input.onHandByLocationItem);
  const jobSupply = input.jobSupplyByLocationPeriodItem;

  const bomDerivedDemand = new Map<string, number>();
  const demandContributors = new Map<string, DemandContributor[]>();
  const consumeFirstRedirect =
    input.consumeFirstRedirect ?? new Map<string, Redirect>();

  const segmentBomByItem = input.segmentBomByItem;
  const commonSurplusBlocked = input.commonSurplusBlocked ?? new Set<string>();
  const demandExcluded = input.demandExcluded ?? new Set<string>();
  const horizonPeriods = input.horizonPeriods ?? periods.length;
  const commonSurplusDraws = new Map<string, number>();
  const groupSegments = input.groupSegments ?? new Set<string>();
  const { planSupply, scrapRateByItem } = input;

  // The pre-swap BOM's edges level too: a project segment explodes through
  // it, so an item it names must be planned after every parent there.
  const withSegmentEdges = (() => {
    if (!segmentBomByItem) return bomByItem;
    const withEdges = new Map(bomByItem);
    for (const [parent, children] of segmentBomByItem) {
      withEdges.set(parent, [...(withEdges.get(parent) ?? []), ...children]);
    }
    return withEdges;
  })();

  const levelingBom =
    consumeFirstRedirect.size === 0
      ? withSegmentEdges
      : (() => {
          const withEdges = new Map(withSegmentEdges);
          for (const [oldItemId, { to }] of consumeFirstRedirect) {
            withEdges.set(oldItemId, [
              ...(withEdges.get(oldItemId) ?? []),
              { itemId: to, quantity: 0, methodType: "Pull from Inventory" }
            ]);
          }
          return withEdges;
        })();

  const { llc, cycleItemIds } = computeLowLevelCodes(levelingBom);

  // A cycle cannot be leveled (rose seeds -> rose -> bouquet -> rose seeds is
  // real production data). Failing the whole company's run for one corrupt
  // loop is worse than planning around it: treat cycle members as leaf items —
  // their own demand still nets and outputs, but nothing explodes THROUGH
  // them — and report them so the caller can log instead of planning quietly
  // wrong.
  //
  // Copy rather than mutate: bomByItem belongs to the caller, which built it
  // and may still read it.
  const withoutCycles = (bom: Map<string, BomChild[]>) =>
    cycleItemIds.size > 0
      ? new Map([...bom].filter(([itemId]) => !cycleItemIds.has(itemId)))
      : bom;
  const explodableBom = withoutCycles(bomByItem);
  const explodableSegmentBom = segmentBomByItem
    ? withoutCycles(segmentBomByItem)
    : explodableBom;

  // Cycle members get no level from the topological pass. Leaving them
  // unleveled would default them to level 0 (`llc.get(id) ?? 0`), so demand a
  // clean parent explodes onto them at a later level would never be netted
  // against on-hand — an overstated requirement. Plan them LAST instead.
  const maxCleanLevel = llc.size > 0 ? Math.max(...llc.values()) : 0;
  const cycleLevel = cycleItemIds.size > 0 ? maxCleanLevel + 1 : maxCleanLevel;
  for (const itemId of cycleItemIds) {
    llc.set(itemId, cycleLevel);
  }

  const maxLevel = cycleLevel;

  const periodIndexById = new Map(periods.map((p, i) => [p.id, i]));

  // Nets one (location, item, segment) across the horizon and explodes its
  // shortfall. `draws` (by period index) is common surplus the segment takes
  // as on-hand in that period.
  const netAndExplode = (
    locationId: string,
    itemId: string,
    segmentId: string,
    draws?: Map<number, number>
  ) => {
    // Supersession applies to the common segment only (spec decision 24).
    const isCommon = segmentId === COMMON_SEGMENT;
    const explodable = isCommon ? explodableBom : explodableSegmentBom;
    const effRepSys = effectiveReplenishment(
      replenishmentSystemByItem.get(itemId)
    );
    const invKey = makeLocationItemKey(locationId, itemId, segmentId);
    const excluded = isCommon && demandExcluded.has(invKey);
    const grossAt = (periodKey: string) => grossDemand.get(periodKey) ?? 0;
    // Running balance for this (location, item) across the planning
    // horizon: starts at on-hand, +supply as each period passes,
    // −demand as we hit it. Floored at 0 because any shortfall is
    // converted into child demand below.
    let running = onHandByLocationItem.get(invKey) ?? 0;

    // MRP v2: a common key with no Consume First redirect may plan its supply
    // through the hook. It sees the whole horizon at once, as lot sizes and
    // buffers need. An item planned from stock alone shows it no demand.
    const planned =
      planSupply && isCommon && !consumeFirstRedirect.has(itemId)
        ? planSupply({
            locationId,
            itemId,
            segmentId,
            grossByPeriod: periods.map((period) =>
              excluded
                ? 0
                : grossAt(makeKey(locationId, period.id, itemId, segmentId))
            ),
            supplyByPeriod: periods.map(
              (period) =>
                jobSupply.get(
                  makeKey(locationId, period.id, itemId, segmentId)
                ) ?? 0
            ),
            onHand: running,
            lowLevelCode: llc.get(itemId) ?? 0
          })
        : null;

    // Only a key the hook plans is planned from stock alone: its gross stays
    // in `grossDemand` for the demand rows, but nothing nets against it. A key
    // the hook leaves alone (a Consume First redirect, a superseded item, one
    // built inline as Make to Order) orders nothing of its own, so its demand
    // still nets, redirects and explodes, or its children never see it.
    const grossOf = (periodKey: string) =>
      excluded && planned ? 0 : grossAt(periodKey);

    for (const [index, period] of periods.entries()) {
      const periodKey = makeKey(locationId, period.id, itemId, segmentId);
      running += jobSupply.get(periodKey) ?? 0;
      running += draws?.get(index) ?? 0;

      const grossQty = grossOf(periodKey);
      if (grossQty <= 0) continue;

      const redirect = isCommon ? consumeFirstRedirect.get(itemId) : undefined;
      if (redirect) {
        // The successor is needed when the old part is: its own order
        // sizing subtracts its lead time from this week.
        running = redirectConsumeFirstShortfall({
          itemId,
          periodKey,
          successorKey: makeKey(locationId, period.id, redirect.to, segmentId),
          factor: redirect.factor,
          grossQty,
          running,
          successorIsMake:
            effectiveReplenishment(
              replenishmentSystemByItem.get(redirect.to)
            ) === "Make",
          bomByItem,
          grossDemand,
          bomDerivedDemand,
          demandContributors
        });
        continue;
      }

      const netRequirement = Math.max(0, grossQty - Math.max(0, running));
      running = Math.max(0, running - grossQty);

      // Buy items never explode — their shortfall surfaces directly in
      // demandForecast / quantityToOrder via the caller. A planned key
      // explodes its planned orders below instead of the raw need.
      if (planned || netRequirement <= 0 || effRepSys !== "Make") continue;

      // With scrap rates (MRP v2) the need is made as a job would make it:
      // the net requirement plus the parent's scrap.
      const explosionQty = scrapRateByItem
        ? netRequirement +
          scrapAllowance(netRequirement, scrapRateByItem.get(itemId) ?? 0)
        : netRequirement;

      // The children are needed when the parent's order starts: its period
      // less the PARENT's lead time. Each child's own order sizing subtracts
      // the child's lead time from that date. Floored at period[0].
      const parentLeadTimeWeeks = round(
        (leadTimeByItem.get(itemId) ?? 7) / 7,
        0,
        RoundingMode.Up
      );
      const targetPeriod =
        periods[
          Math.max(
            0,
            (periodIndexById.get(period.id) ?? 0) - parentLeadTimeWeeks
          )
        ];
      if (!targetPeriod) continue;

      const children = explodable.get(itemId) ?? [];
      for (const child of children) {
        // MTO + Make = "subjob will be auto-spawned at parent release";
        // skip the forecast write to avoid double-counting once it exists.
        const inline = isInlineProduction(
          child,
          replenishmentSystemByItem.get(child.itemId)
        );
        // A child that is made inline adds its scrap when it explodes.
        const childQty = childDemand(
          child,
          explosionQty,
          scrapRateByItem,
          inline
        );

        const childKey = makeKey(
          locationId,
          targetPeriod.id,
          child.itemId,
          segmentId
        );
        grossDemand.set(childKey, (grossDemand.get(childKey) ?? 0) + childQty);
        if (!inline) {
          bomDerivedDemand.set(
            childKey,
            (bomDerivedDemand.get(childKey) ?? 0) + childQty
          );
        }

        const parentContributors = [
          ...(demandContributors.get(periodKey) ?? []),
          ...(topLevelContributors.get(periodKey) ?? [])
        ];
        if (parentContributors.length > 0) {
          const childContributors = demandContributors.get(childKey) ?? [];
          // Contributors are gross. In a group segment, each member keeps
          // its share of the net requirement only: on-hand and supply have
          // covered the rest. Other segments keep their gross contributors.
          const netShare = groupSegments.has(segmentId)
            ? netRequirement / grossQty
            : 1;
          for (const pc of parentContributors) {
            childContributors.push({
              ...pc,
              quantity: pc.quantity * netShare * child.quantity,
              // A substituted child carries the old part it replaced so the
              // demand can be shown as "redirected from <old part>".
              redirectedFromItemId:
                child.redirectedFromItemId ?? pc.redirectedFromItemId,
              perAssemblyQuantity: child.quantity
            });
          }
          demandContributors.set(childKey, childContributors);
        }
      }
    }

    if (planned && effRepSys === "Make") {
      explodePlannedOrders(locationId, itemId, segmentId, planned, explodable);
    }

    // Persist the trailing balance so the next LLC layer (or a later
    // call) sees the consumed/produced state of this item. A planned key
    // writes the Phase 1 balance too: planned receipts never enter it, so
    // the common surplus a project segment may draw (on-hand only) and
    // everything read from this balance stay as in Phase 1.
    onHandByLocationItem.set(invKey, running);
  };

  const clampPeriodIndex = (index: number) =>
    Math.max(0, Math.min(periods.length - 1, index));

  // Explodes the hook's planned orders of one key: each order's quantity, at
  // its release period, with no child lead-time offset (the order's own
  // dates already carry it).
  const explodePlannedOrders = (
    locationId: string,
    itemId: string,
    segmentId: string,
    planned: PlannedSupplyResult,
    explodable: Map<string, BomChild[]>
  ) => {
    // Two orders for the demand of one period (a lot split) pass its
    // contributors to each BOM line once, as the Phase 1 path does.
    const inheritedContributorPeriods = new Set<string>();

    for (const explosion of planned.explosions) {
      if (explosion.quantity <= 0) continue;
      const releasePeriod =
        periods[clampPeriodIndex(explosion.releasePeriodIndex)];
      const contributorPeriod =
        periods[clampPeriodIndex(explosion.contributorPeriodIndex)];
      if (!releasePeriod || !contributorPeriod) continue;
      const contributorKey = makeKey(
        locationId,
        contributorPeriod.id,
        itemId,
        segmentId
      );

      for (const [line, child] of (explodable.get(itemId) ?? []).entries()) {
        const inline = isInlineProduction(
          child,
          replenishmentSystemByItem.get(child.itemId)
        );
        // A Make to Order child that is made gets its own job, which adds
        // the scrap itself.
        const childQty = childDemand(
          child,
          explosion.quantity,
          scrapRateByItem,
          inline
        );

        const childKey = makeKey(
          locationId,
          releasePeriod.id,
          child.itemId,
          segmentId
        );
        grossDemand.set(childKey, (grossDemand.get(childKey) ?? 0) + childQty);
        if (!inline) {
          bomDerivedDemand.set(
            childKey,
            (bomDerivedDemand.get(childKey) ?? 0) + childQty
          );
        }

        const inheritKey = `${contributorPeriod.id}${KEY_SEP}${line}`;
        if (inheritedContributorPeriods.has(inheritKey)) continue;
        inheritedContributorPeriods.add(inheritKey);
        const parentContributors = [
          ...(demandContributors.get(contributorKey) ?? []),
          ...(topLevelContributors.get(contributorKey) ?? [])
        ];
        if (parentContributors.length === 0) continue;
        // Contributors are gross, and a planned key is never a group
        // segment, so each keeps its whole quantity per child.
        const childContributors = demandContributors.get(childKey) ?? [];
        for (const pc of parentContributors) {
          childContributors.push({
            ...pc,
            quantity: pc.quantity * child.quantity,
            redirectedFromItemId:
              child.redirectedFromItemId ?? pc.redirectedFromItemId,
            perAssemblyQuantity: child.quantity
          });
        }
        demandContributors.set(childKey, childContributors);
      }
    }
  };

  // A project segment's shortfall per period after its own on-hand and
  // supply: what it could take from common surplus. Nothing is changed.
  const segmentNeeds = (
    locationId: string,
    itemId: string,
    segmentId: string
  ): SegmentQuantity[] => {
    const needs: SegmentQuantity[] = [];
    let running =
      onHandByLocationItem.get(
        makeLocationItemKey(locationId, itemId, segmentId)
      ) ?? 0;
    for (const [index, period] of periods.entries()) {
      const periodKey = makeKey(locationId, period.id, itemId, segmentId);
      running += jobSupply.get(periodKey) ?? 0;
      const grossQty = grossDemand.get(periodKey) ?? 0;
      if (grossQty <= 0) continue;
      const need = Math.max(0, grossQty - Math.max(0, running));
      running = Math.max(0, running - grossQty);
      if (need > 0)
        needs.push({ segmentId, periodIndex: index, quantity: need });
    }
    return needs;
  };

  for (let level = 0; level <= maxLevel; level++) {
    // LLC layer: ensure every parent's netting is done before its children
    // get demand added — otherwise we'd miss BOM-derived demand mid-walk.
    const locItemsAtLevel = new Set<string>();
    for (const [key, qty] of grossDemand) {
      if (qty <= 0) continue;
      const [locationId, , itemId, segmentId] = splitKey(key);
      if ((llc.get(itemId) ?? 0) === level) {
        locItemsAtLevel.add(makeLocationItemKey(locationId, itemId, segmentId));
      }
    }
    // A buffer policy can need supply with no demand at all.
    for (const locItem of input.extraPlanningKeys ?? []) {
      const [, itemId, segmentId] = splitLocationItemKey(locItem);
      if (segmentId !== COMMON_SEGMENT) continue;
      if ((llc.get(itemId) ?? 0) === level) locItemsAtLevel.add(locItem);
    }

    // The common segment nets first, so its demand is final when a project
    // segment of the same item measures the common surplus. Project segments
    // follow, grouped by location and item, in segment id order.
    const segmentsByLocationItem = new Map<string, string[]>();
    for (const locItem of locItemsAtLevel) {
      // A parent's segment is its children's: demand in segment S explodes
      // into segment S.
      const [locationId, itemId, segmentId] = splitLocationItemKey(locItem);
      if (segmentId === COMMON_SEGMENT) {
        netAndExplode(locationId, itemId, segmentId);
        continue;
      }
      const commonKey = makeLocationItemKey(locationId, itemId);
      const segments = segmentsByLocationItem.get(commonKey) ?? [];
      segments.push(segmentId);
      segmentsByLocationItem.set(commonKey, segments);
    }

    for (const [commonKey, segments] of segmentsByLocationItem) {
      segments.sort();
      const [locationId, itemId] = splitLocationItemKey(commonKey);

      // Own segment first, then the common segment's true surplus (on-hand
      // that common demand does not need within the horizon), in one
      // allocation for every segment of this item and location.
      const drawsBySegment = new Map<string, Map<number, number>>();
      if (!commonSurplusBlocked.has(commonKey)) {
        const needs = segments.flatMap((segmentId) =>
          segmentNeeds(locationId, itemId, segmentId)
        );
        const commonOnHand = input.onHandByLocationItem.get(commonKey) ?? 0;
        if (needs.length > 0 && commonOnHand > 0) {
          const commonDemand = periods.map(
            (period) =>
              grossDemand.get(makeKey(locationId, period.id, itemId)) ?? 0
          );
          const { draws } = allocateCommonSurplus({
            surplusByPeriod: surplusWithinHorizon(
              commonOnHand,
              commonDemand,
              horizonPeriods
            ),
            needs
          });
          for (const draw of draws) {
            const period = periods[draw.periodIndex];
            if (!period) continue;
            const bySegment =
              drawsBySegment.get(draw.segmentId) ?? new Map<number, number>();
            bySegment.set(
              draw.periodIndex,
              (bySegment.get(draw.periodIndex) ?? 0) + draw.quantity
            );
            drawsBySegment.set(draw.segmentId, bySegment);
            const drawKey = makeKey(
              locationId,
              period.id,
              itemId,
              draw.segmentId
            );
            commonSurplusDraws.set(
              drawKey,
              (commonSurplusDraws.get(drawKey) ?? 0) + draw.quantity
            );
          }
        }
      }

      // Then new supply: the remainder after the draw nets and explodes.
      for (const segmentId of segments) {
        netAndExplode(
          locationId,
          itemId,
          segmentId,
          drawsBySegment.get(segmentId)
        );
      }
    }
  }

  return {
    grossDemand,
    bomDerivedDemand,
    demandContributors,
    cycleItemIds,
    commonSurplusDraws
  };
}

/**
 * The common segment's true surplus per period, looking `horizonPeriods`
 * periods ahead: demand beyond the horizon does not hold stock back.
 */
function surplusWithinHorizon(
  onHand: number,
  demandByPeriod: number[],
  horizonPeriods: number
): number[] {
  if (horizonPeriods >= demandByPeriod.length) {
    return trueSurplusByPeriod(onHand, demandByPeriod);
  }
  return demandByPeriod.map(
    (_, t) =>
      trueSurplusByPeriod(onHand, demandByPeriod.slice(0, t + horizonPeriods))[
        t
      ] ?? 0
  );
}

export function netConsumeFirstContributors(args: {
  itemId: string;
  contributors: DemandContributor[];
  grossQty: number;
  running: number;
  factor: number;
  perAssemblyOf: (c: DemandContributor) => number;
}): {
  kept: DemandContributor[];
  moved: DemandContributor[];
  consumed: number;
  running: number;
} {
  const { itemId, contributors, grossQty, factor, perAssemblyOf } = args;
  let running = Math.max(0, args.running);
  const kept: DemandContributor[] = [];
  const moved: DemandContributor[] = [];
  let attributed = 0;
  let consumed = 0;
  for (const c of contributors) {
    // A contributor can carry more than this period needs: a lot split gives
    // a week's contributors to its first release only. Its share is capped at
    // the period's demand, so stock is left for the later releases.
    const share = Math.min(c.quantity, Math.max(0, grossQty - attributed));
    const take = Math.min(
      share,
      consumableInWholeAssemblies(running, perAssemblyOf(c))
    );
    running -= take;
    attributed += share;
    consumed += take;
    if (take > 0) kept.push({ ...c, quantity: take });
    if (share - take > 0) {
      moved.push({
        ...c,
        quantity: (share - take) * factor,
        redirectedFromItemId: c.redirectedFromItemId ?? itemId,
        perAssemblyQuantity:
          c.perAssemblyQuantity == null
            ? undefined
            : c.perAssemblyQuantity * factor
      });
    }
  }
  const unattributed = Math.max(0, grossQty - attributed);
  const unitTake = Math.min(running, unattributed);
  running -= unitTake;
  consumed += unitTake;
  return { kept, moved, consumed, running };
}

function redirectConsumeFirstShortfall(args: {
  itemId: string;
  periodKey: string;
  successorKey: string;
  factor: number;
  grossQty: number;
  running: number;
  successorIsMake: boolean;
  bomByItem: Map<string, BomChild[]>;
  grossDemand: Map<string, number>;
  bomDerivedDemand: Map<string, number>;
  demandContributors: Map<string, DemandContributor[]>;
}): number {
  const {
    itemId,
    periodKey,
    successorKey,
    factor,
    grossQty,
    successorIsMake,
    bomByItem,
    grossDemand,
    bomDerivedDemand,
    demandContributors
  } = args;

  const contributors = demandContributors.get(periodKey) ?? [];
  const { kept, moved, consumed, running } = netConsumeFirstContributors({
    itemId,
    contributors,
    grossQty,
    running: args.running,
    factor,
    perAssemblyOf: (c) =>
      c.perAssemblyQuantity ??
      bomByItem.get(c.parentItemId)?.find((child) => child.itemId === itemId)
        ?.quantity ??
      0
  });

  const shortfall = grossQty - consumed;
  if (shortfall <= 0) return running;

  const keptShare = consumed / grossQty;
  const derivedOld = bomDerivedDemand.get(periodKey) ?? 0;
  const keptDerived = derivedOld * keptShare;
  if (keptDerived > 0) {
    bomDerivedDemand.set(periodKey, keptDerived);
  } else {
    bomDerivedDemand.delete(periodKey);
  }
  grossDemand.set(
    successorKey,
    (grossDemand.get(successorKey) ?? 0) + shortfall * factor
  );
  const movedDerived = successorIsMake
    ? (derivedOld - keptDerived) * factor
    : shortfall * factor;
  if (movedDerived > 0) {
    bomDerivedDemand.set(
      successorKey,
      (bomDerivedDemand.get(successorKey) ?? 0) + movedDerived
    );
  }

  if (contributors.length > 0) {
    if (kept.length > 0) {
      demandContributors.set(periodKey, kept);
    } else {
      demandContributors.delete(periodKey);
    }
    demandContributors.set(
      successorKey,
      (demandContributors.get(successorKey) ?? []).concat(moved)
    );
  }
  return running;
}
