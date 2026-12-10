// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { DB } from "@carbon/database/client";
import type { BatchType } from "@carbon/utils/batch-duration";
import { batchDuration } from "@carbon/utils/batch-duration";
import { datetime } from "@carbon/utils/datetime";
import type { Kysely } from "kysely";
import type { CalendarWindow } from "./calendar-utils.ts";
import { nextWorkingInstant } from "./calendar-utils.ts";
import { composeBatchNoEstimatesConflict } from "./conflict-messages.ts";
import { msToInstantIso, toInstantMs } from "./date-utils.ts";
import { calculateDurationBreakdown } from "./duration-calculator.ts";
import type {
  KyselyMasterDataProvider,
  LiveReservation
} from "./master-data-provider.ts";
import { claimLocationSave, lockLocationSchedule } from "./persist-location.ts";
import { allocateOperation, isConflict } from "./slot-allocator.ts";

/**
 * Batch pre-pass: place every RELEASED (`Active`/`Completing`) operation batch
 * at the location as ONE scheduling unit — one coalesced work-center
 * reservation tagged `jobOperationBatchId`, members pinned to the window —
 * BEFORE the per-job forward passes run. The per-job passes then treat member
 * operations as fixed-window (like pinned Outside Processing) and chain each
 * member's downstream after the batch end.
 *
 * Anchoring: the batch starts no earlier than `max(now, member predecessors'
 * PERSISTED projectedCompletionAt)` — the engine's own last-wave forecasts
 * (precedent: the need-by pass reads stored pins). A predecessor freshly
 * placed later than the batch start this wave surfaces as a conflict flag on
 * the member (in the selector), and the next wave converges.
 *
 * Duration follows `process.batchType`: run_i = `max(labor_i, machine_i)`,
 * combined `setup(max) + Σ run` (Sequential) or `setup(max) + max run`
 * (Simultaneous), net of progress via the shared `batchDuration` from
 * `@carbon/utils`. Its sibling `batchPlanBreakdown` (same `@carbon/utils`
 * module, same run-combining rule) computes the display totals for the builder
 * estimate, the drawer, and the MES batch surfaces without progress netting —
 * so the reservation and the UI can never disagree.
 *
 * `Planned` batches are deliberately NOT here — their members schedule per-op
 * exactly as before release (bounded residual over-booking that disappears at
 * release). Employee finiteness is also deliberately absent in v1: the batch
 * reserves the work center only (one crew on one machine; documented
 * optimism for ability-gated batchable processes).
 */

/**
 * Placeholder window for a Released batch whose members have no time
 * standards: wide enough for the forecast to draw a bar, honest about
 * holding nothing (`workHours` 0, `isPlaceholder` — never blocks the
 * machine).
 */
const NO_ESTIMATE_PLACEHOLDER_HOURS = 1;

export type BatchPlacement = {
  batchId: string;
  batchReadableId: string | null;
  workCenterId: string;
  /** epoch-ms window the members are pinned to */
  startAt: number;
  endAt: number;
  /** Set when the batch got a placeholder window instead of a real slot. */
  conflict: string | null;
};

export type BatchMemberInput = {
  id: string;
  jobId: string;
  /** full planned content, seconds (gross — batchDuration nets internally) */
  setupSeconds: number;
  laborSeconds: number;
  machineSeconds: number;
  operationQuantity: number;
  quantityComplete: number;
  /** Done/Canceled members contribute nothing and are not pinned */
  isOpen: boolean;
  /** max persisted projectedCompletionAt of upstream ops in the same method, epoch-ms */
  predecessorEndMs: number | null;
};

export type BatchToPlace = {
  id: string;
  readableId: string | null;
  workCenterId: string | null;
  /**
   * When `workCenterId` is null: the ACTIVE work centers at the location that
   * can run the batch's process. The pre-pass auto-selects the earliest-finish
   * candidate — the same load-balancing rule single operations get — so
   * release never waits on a human picking a machine.
   */
  candidateWorkCenterIds: string[];
  batchType: BatchType;
  hasAnyEvent: boolean;
  members: BatchMemberInput[];
};

export type PlacedBatchReservation = {
  batchId: string;
  workCenterId: string;
  /** deterministic anchor: the min open member op id (columns are NOT NULL) */
  anchorOperationId: string;
  anchorJobId: string;
  startAt: number;
  endAt: number;
  workHours: number;
  isPlaceholder: boolean;
};

type WorkCenterReservationInterval = {
  startAt: number;
  endAt: number;
  readableJobId?: string;
};

/**
 * Pure planning core (unit-tested): deterministic order, anchor, duration,
 * slot search, in-memory accumulation so later batches see earlier ones.
 */
export function planBatchPlacements(args: {
  batches: BatchToPlace[];
  /** the location run's job order — batches claim in their best member's turn */
  orderedJobIds: string[];
  now: number;
  horizonEnd: number;
  timeZone: string;
  windowsByWorkCenter: Map<string, CalendarWindow[]>;
  reservationsByWorkCenter: Map<string, WorkCenterReservationInterval[]>;
}): {
  placements: Map<string, BatchPlacement>;
  reservations: PlacedBatchReservation[];
  /** batches whose work center was AUTO-selected (they had none) → chosen id */
  selectedWorkCenters: Map<string, string>;
} {
  const {
    batches,
    orderedJobIds,
    now,
    horizonEnd,
    timeZone,
    windowsByWorkCenter,
    reservationsByWorkCenter
  } = args;

  const placements = new Map<string, BatchPlacement>();
  const reservationRows: PlacedBatchReservation[] = [];
  const selectedWorkCenters = new Map<string, string>();

  // Deterministic batch order: the position of the batch's best-placed member
  // job in the run's deadline/priority order, tie-broken by batch id.
  const jobRank = new Map<string, number>();
  orderedJobIds.forEach((id, i) => jobRank.set(id, i));
  const rankOf = (batch: BatchToPlace): number => {
    let best = Number.POSITIVE_INFINITY;
    for (const m of batch.members) {
      const r = jobRank.get(m.jobId);
      if (r !== undefined && r < best) best = r;
    }
    return best;
  };
  const ordered = [...batches].sort((a, b) => {
    const dr = rankOf(a) - rankOf(b);
    if (dr !== 0) return dr;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  // Local accumulation: a placed batch blocks the machine for the batches
  // after it (placeholders never block, mirroring the engine).
  const accumulated = new Map<string, WorkCenterReservationInterval[]>();
  const intervalsFor = (wcId: string): WorkCenterReservationInterval[] => [
    ...(reservationsByWorkCenter.get(wcId) ?? []),
    ...(accumulated.get(wcId) ?? [])
  ];

  for (const batch of ordered) {
    // Candidates: the assigned work center, or — when none is assigned — the
    // process's active work centers, auto-selected by earliest finish below.
    // No candidates at all (nothing can run the process here) degrades to
    // per-member placement, the pre-feature behavior.
    const candidates = batch.workCenterId
      ? [batch.workCenterId]
      : [...batch.candidateWorkCenterIds].sort();
    if (candidates.length === 0) continue;

    const open = batch.members.filter((m) => m.isOpen);
    if (open.length === 0) continue;

    const durationSeconds = batchDuration(
      open.map((m) => ({
        setupDuration: m.setupSeconds,
        laborDuration: m.laborSeconds,
        machineDuration: m.machineSeconds,
        operationQuantity: m.operationQuantity,
        quantityComplete: m.quantityComplete
      })),
      batch.batchType,
      { hasAnyEvent: batch.hasAnyEvent }
    );
    const durationHours = durationSeconds / 3_600;
    // Zero duration = the open members carry no time standards at all. The
    // batch cannot be sized, but a Released batch must never silently vanish
    // — this reservation is its ONLY forecast surface — so it skips the slot
    // search and takes the placeholder branch below, flagged with the data
    // gap instead of a capacity conflict.
    const hasNoEstimates = durationSeconds <= 0;

    let anchor = now;
    for (const m of open) {
      if (m.predecessorEndMs !== null && m.predecessorEndMs > anchor) {
        anchor = m.predecessorEndMs;
      }
    }

    // Earliest finish across the candidates — a busy machine yields a later
    // finish, so this load-balances naturally (the engine's own selection
    // rule). Ties: fewer existing reservations (the emptier machine), then id.
    let best: {
      workCenterId: string;
      start: number;
      end: number;
      load: number;
    } | null = null;
    let firstConflict: string | null = null;
    if (hasNoEstimates) {
      firstConflict = composeBatchNoEstimatesConflict(batch.readableId);
    }
    for (const candidateId of hasNoEstimates ? [] : candidates) {
      const allocation = allocateOperation({
        durationHours,
        earliestStart: anchor,
        horizonEnd,
        capacity: {
          workCenter: { id: candidateId, alwaysOn: false },
          windows: windowsByWorkCenter.get(candidateId) ?? [],
          reservations: intervalsFor(candidateId)
        },
        timeZone
      });
      if (isConflict(allocation)) {
        firstConflict ??= allocation.conflict;
        continue;
      }
      const load = intervalsFor(candidateId).length;
      if (
        best === null ||
        allocation.end < best.end ||
        (allocation.end === best.end && load < best.load)
      ) {
        best = {
          workCenterId: candidateId,
          start: allocation.start,
          end: allocation.end,
          load
        };
      }
    }

    let workCenterId: string;
    let startAt: number;
    let endAt: number;
    let conflict: string | null = null;
    let isPlaceholder = false;
    if (best === null) {
      // Mirror the engine's unplaceable-op pattern: a non-binding placeholder
      // window (calendar time from the anchor) on the first candidate that
      // surfaces the batch on the forecast without holding the machine. A
      // no-estimate batch's work content is zero, so it takes a nominal hour
      // — wide enough for the timeline to draw a bar; `workHours` stays 0.
      workCenterId = candidates[0]!;
      // Snap the marker onto a working day so it never renders on a night or
      // weekend just because `now` (the anchor) fell there — it holds no
      // capacity, so this only moves where the bar is drawn.
      startAt = nextWorkingInstant(
        windowsByWorkCenter.get(workCenterId) ?? [],
        anchor
      );
      const placeholderHours = hasNoEstimates
        ? NO_ESTIMATE_PLACEHOLDER_HOURS
        : durationHours;
      endAt = startAt + placeholderHours * 3_600_000;
      conflict = firstConflict;
      isPlaceholder = true;
    } else {
      workCenterId = best.workCenterId;
      startAt = best.start;
      endAt = best.end;
      const list = accumulated.get(workCenterId) ?? [];
      list.push({
        startAt,
        endAt,
        readableJobId: batch.readableId ?? undefined
      });
      accumulated.set(workCenterId, list);
    }
    if (!batch.workCenterId) {
      selectedWorkCenters.set(batch.id, workCenterId);
    }

    for (const m of open) {
      placements.set(m.id, {
        batchId: batch.id,
        batchReadableId: batch.readableId,
        workCenterId,
        startAt,
        endAt,
        conflict
      });
    }

    const anchorMember = [...open].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    )[0]!;
    reservationRows.push({
      batchId: batch.id,
      workCenterId,
      anchorOperationId: anchorMember.id,
      anchorJobId: anchorMember.jobId,
      startAt,
      endAt,
      workHours: durationHours,
      isPlaceholder
    });
  }

  return { placements, reservations: reservationRows, selectedWorkCenters };
}

/**
 * The work-center bookings a released batch places around. The pre-pass runs
 * before the per-job passes, so the stored bookings of jobs this run re-plans
 * are about to be replaced and must not block the batch. This location's own
 * batch rows are rewritten here; other batches' rows always block.
 */
export function batchBlockingReservations(args: {
  reservations: LiveReservation[];
  batchIds: string[];
  rerunJobIds: string[];
}): Map<string, WorkCenterReservationInterval[]> {
  const batchIds = new Set(args.batchIds);
  const rerunJobIds = new Set(args.rerunJobIds);
  const byWorkCenter = new Map<string, WorkCenterReservationInterval[]>();
  for (const r of args.reservations) {
    if (r.resourceKind !== "WorkCenter") continue;
    if (r.jobOperationBatchId) {
      if (batchIds.has(r.jobOperationBatchId)) continue;
    } else if (rerunJobIds.has(r.jobId)) {
      continue;
    }
    const list = byWorkCenter.get(r.resourceId) ?? [];
    list.push({
      startAt: r.startAt,
      endAt: r.endAt,
      readableJobId: r.readableJobId
    });
    byWorkCenter.set(r.resourceId, list);
  }
  return byWorkCenter;
}

/**
 * I/O wrapper: load Released batches + members + predecessors + availability,
 * run the pure core, and (when `persist`) rewrite the batch-tagged
 * `capacityReservation` rows in one transaction.
 *
 * `persist: false` (expedite what-if) reuses the EXISTING batch rows as the
 * placement map instead of recomputing — the simulation must agree with the
 * reservations its snapshot already contains.
 */
export async function placeReleasedBatches(args: {
  db: Kysely<DB>;
  provider: KyselyMasterDataProvider;
  companyId: string;
  locationId: string;
  now: number;
  userId: string;
  orderedJobIds: string[];
  horizonEnd: number;
  /**
   * False for a what-if: mirror the stored batch rows. Otherwise the run's
   * start (`databaseNow`): the write is skipped when a run that started
   * later already saved the location (`claimLocationSave`).
   */
  persist: false | { runStartedAt: string };
}): Promise<Map<string, BatchPlacement>> {
  const {
    db,
    provider,
    companyId,
    locationId,
    now,
    userId,
    orderedJobIds,
    horizonEnd,
    persist
  } = args;

  const batchRows = await db
    .selectFrom("jobOperationBatch as b")
    .innerJoin("process as p", (join) =>
      join
        .onRef("p.id", "=", "b.processId")
        .onRef("p.companyId", "=", "b.companyId")
    )
    .select([
      "b.id",
      "b.readableId",
      "b.workCenterId",
      "b.processId",
      "p.batchType"
    ])
    .where("b.companyId", "=", companyId)
    .where("b.locationId", "=", locationId)
    .where("b.status", "in", ["Active", "Completing"])
    .execute();

  if (batchRows.length === 0) return new Map();
  const batchIds = batchRows.map((b) => b.id);

  // Auto-selection candidates for batches released without a work center:
  // the ACTIVE work centers at this location that can run the batch's process.
  const unassignedProcessIds = [
    ...new Set(batchRows.filter((b) => !b.workCenterId).map((b) => b.processId))
  ];
  const candidateRows = unassignedProcessIds.length
    ? await db
        .selectFrom("workCenterProcess as wcp")
        .innerJoin("workCenter as wc", "wc.id", "wcp.workCenterId")
        .select(["wcp.processId", "wcp.workCenterId"])
        .where("wcp.companyId", "=", companyId)
        .where("wcp.processId", "in", unassignedProcessIds)
        .where("wc.companyId", "=", companyId)
        .where("wc.locationId", "=", locationId)
        .where("wc.active", "=", true)
        .execute()
    : [];
  const candidatesByProcess = new Map<string, string[]>();
  for (const r of candidateRows) {
    const list = candidatesByProcess.get(r.processId) ?? [];
    list.push(r.workCenterId);
    candidatesByProcess.set(r.processId, list);
  }

  const memberRows = await db
    .selectFrom("jobOperation")
    .select([
      "id",
      "jobId",
      "jobOperationBatchId",
      "jobMakeMethodId",
      "order",
      "status",
      "setupTime",
      "setupUnit",
      "laborTime",
      "laborUnit",
      "machineTime",
      "machineUnit",
      "operationQuantity",
      "quantityComplete"
    ])
    .where("companyId", "=", companyId)
    .where("jobOperationBatchId", "in", batchIds)
    .execute();

  if (persist === false) {
    // What-if: mirror the persisted rows, never rewrite them.
    const existing = await db
      .selectFrom("capacityReservation")
      .select(["jobOperationBatchId", "resourceId", "startAt", "endAt"])
      .where("companyId", "=", companyId)
      .where("jobOperationBatchId", "in", batchIds)
      .where("scenarioId", "is", null)
      .execute();
    const windowByBatch = new Map(
      existing.map((r) => [
        r.jobOperationBatchId as string,
        {
          workCenterId: r.resourceId,
          startAt: toInstantMs(r.startAt as unknown as Date | string),
          endAt: toInstantMs(r.endAt as unknown as Date | string)
        }
      ])
    );
    const readableByBatch = new Map(batchRows.map((b) => [b.id, b.readableId]));
    const placements = new Map<string, BatchPlacement>();
    for (const m of memberRows) {
      if (m.status === "Done" || m.status === "Canceled") continue;
      const w = m.jobOperationBatchId
        ? windowByBatch.get(m.jobOperationBatchId)
        : undefined;
      if (!w) continue;
      placements.set(m.id, {
        batchId: m.jobOperationBatchId!,
        batchReadableId: readableByBatch.get(m.jobOperationBatchId!) ?? null,
        workCenterId: w.workCenterId,
        startAt: w.startAt,
        endAt: w.endAt,
        conflict: null
      });
    }
    return placements;
  }

  // Batch-level "any event" — setup counts done once the shared timer ran.
  const eventRows = await db
    .selectFrom("productionEvent")
    .select("jobOperationBatchId")
    .distinct()
    .where("companyId", "=", companyId)
    .where("jobOperationBatchId", "in", batchIds)
    .execute();
  const batchesWithEvents = new Set(
    eventRows.map((r) => r.jobOperationBatchId).filter(Boolean) as string[]
  );

  // Predecessor forecasts: persisted projectedCompletionAt of same-method ops
  // with a lower topological "order". Ops in the SAME batch never anchor it
  // (self-reference), and Done/Canceled predecessors are historical — a past
  // instant loses to `now` in the anchor max anyway, so they can stay.
  const methodIds = [
    ...new Set(memberRows.map((m) => m.jobMakeMethodId).filter(Boolean))
  ] as string[];
  const memberIdSet = new Set(memberRows.map((m) => m.id));
  const predecessorRows = methodIds.length
    ? await db
        .selectFrom("jobOperation")
        .select(["id", "jobMakeMethodId", "order", "projectedCompletionAt"])
        .where("companyId", "=", companyId)
        .where("jobMakeMethodId", "in", methodIds)
        .where("projectedCompletionAt", "is not", null)
        .execute()
    : [];
  const predsByMethod = new Map<string, { order: number; endMs: number }[]>();
  for (const p of predecessorRows) {
    if (!p.jobMakeMethodId || memberIdSet.has(p.id)) continue;
    const list = predsByMethod.get(p.jobMakeMethodId) ?? [];
    list.push({
      order: Number(p.order ?? 0),
      endMs: toInstantMs(p.projectedCompletionAt as unknown as Date | string)
    });
    predsByMethod.set(p.jobMakeMethodId, list);
  }
  const predecessorEndFor = (m: (typeof memberRows)[number]): number | null => {
    if (!m.jobMakeMethodId) return null;
    const list = predsByMethod.get(m.jobMakeMethodId);
    if (!list) return null;
    const order = Number(m.order ?? 0);
    let max: number | null = null;
    for (const p of list) {
      if (p.order < order && (max === null || p.endMs > max)) {
        max = p.endMs;
      }
    }
    return max;
  };

  const membersByBatch = new Map<string, BatchMemberInput[]>();
  for (const m of memberRows) {
    if (!m.jobOperationBatchId) continue;
    const breakdown = calculateDurationBreakdown({
      id: m.id,
      setupTime: m.setupTime,
      setupUnit: m.setupUnit,
      laborTime: m.laborTime,
      laborUnit: m.laborUnit,
      machineTime: m.machineTime,
      machineUnit: m.machineUnit,
      operationQuantity: m.operationQuantity
    } as Parameters<typeof calculateDurationBreakdown>[0]);
    const list = membersByBatch.get(m.jobOperationBatchId) ?? [];
    list.push({
      id: m.id,
      jobId: m.jobId,
      setupSeconds: breakdown.setupHours * 3_600,
      laborSeconds: breakdown.laborHours * 3_600,
      machineSeconds: breakdown.machineHours * 3_600,
      operationQuantity: Number(m.operationQuantity ?? 0),
      quantityComplete: Number(m.quantityComplete ?? 0),
      isOpen: m.status !== "Done" && m.status !== "Canceled",
      predecessorEndMs: predecessorEndFor(m)
    });
    membersByBatch.set(m.jobOperationBatchId, list);
  }

  const batches: BatchToPlace[] = batchRows.map((b) => ({
    id: b.id,
    readableId: b.readableId,
    workCenterId: b.workCenterId,
    candidateWorkCenterIds: b.workCenterId
      ? []
      : (candidatesByProcess.get(b.processId) ?? []),
    batchType: (b.batchType ?? "Sequential") as BatchType,
    hasAnyEvent: batchesWithEvents.has(b.id),
    members: membersByBatch.get(b.id) ?? []
  }));

  const workCenterIds = [
    ...new Set(
      batches.flatMap((b) =>
        b.workCenterId ? [b.workCenterId] : b.candidateWorkCenterIds
      )
    )
  ];
  const [windowsByWorkCenter, liveReservations, location] = await Promise.all([
    provider.getWorkCenterAvailability(workCenterIds, now, horizonEnd),
    provider.getLiveReservations(now, []),
    db
      .selectFrom("location")
      .select("timezone")
      .where("id", "=", locationId)
      .where("companyId", "=", companyId)
      .executeTakeFirst()
  ]);

  const reservationsByWorkCenter = batchBlockingReservations({
    reservations: liveReservations,
    batchIds,
    rerunJobIds: orderedJobIds
  });

  const { placements, reservations, selectedWorkCenters } = planBatchPlacements(
    {
      batches,
      orderedJobIds,
      now,
      horizonEnd,
      timeZone: location?.timezone ?? "UTC",
      windowsByWorkCenter,
      reservationsByWorkCenter
    }
  );

  // One transaction: the old batch rows disappear only together with the new
  // ones appearing — the per-job runs that follow read a consistent set.
  const { runStartedAt } = persist;
  await db.transaction().execute(async (trx) => {
    await lockLocationSchedule(trx, locationId);
    // A newer run already saved: its batch rows stand. This run's own save
    // is skipped the same way, so its placements are never stored.
    if (
      !(await claimLocationSave(trx, { companyId, locationId, runStartedAt }))
    ) {
      return;
    }

    // Persist auto-selected work centers to the batch (and its members —
    // mirroring the server fn's "assigning a work center writes it to every
    // member"). The IS NULL guard defers to a human pick that landed after
    // this wave's read; the next wave then places on theirs (sticky).
    for (const [batchId, workCenterId] of selectedWorkCenters) {
      const assigned = await trx
        .updateTable("jobOperationBatch")
        .set({
          workCenterId,
          updatedBy: userId,
          updatedAt: datetime.timestamp()
        })
        .where("id", "=", batchId)
        .where("companyId", "=", companyId)
        .where("workCenterId", "is", null)
        .executeTakeFirst();
      if (Number(assigned.numUpdatedRows ?? 0) > 0) {
        // execution-state write: the batch's work center, set by the scheduler
        await trx
          .updateTable("jobOperation")
          .set({ workCenterId, updatedBy: userId })
          .where("jobOperationBatchId", "=", batchId)
          .where("companyId", "=", companyId)
          .execute();
      }
    }

    await trx
      .deleteFrom("capacityReservation")
      .where("companyId", "=", companyId)
      .where("jobOperationBatchId", "in", batchIds)
      .execute();

    if (reservations.length > 0) {
      await trx
        .insertInto("capacityReservation")
        .values(
          reservations.map((r) => ({
            resourceKind: "WorkCenter" as const,
            resourceId: r.workCenterId,
            operationId: r.anchorOperationId,
            jobId: r.anchorJobId,
            jobOperationBatchId: r.batchId,
            companyId,
            startAt: msToInstantIso(r.startAt),
            endAt: msToInstantIso(r.endAt),
            workHours: r.workHours,
            isPlaceholder: r.isPlaceholder,
            createdBy: userId
          }))
        )
        .execute();
    }
  });

  return placements;
}
