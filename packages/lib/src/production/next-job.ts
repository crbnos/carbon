// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Next up: each work center's next job, and the gate that holds a worker to it
// when the company requires the next job. The MES schedule badge reads
// `nextUpByWorkCenter`; the screens and both server Starts reach the gate
// through `loadStartGates`. The gate fails open on a failed read: it is a
// dispatch discipline, not a safety rule.

import type { Database } from "@carbon/database";
import type { PageGate } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import { chunkArray } from "@carbon/utils/arrays";
import type { SupabaseClient } from "@supabase/supabase-js";
import { compareQueueCards, queueCardKey } from "./queue-order";

const log = getLogger("lib", "next-job");

type Client = SupabaseClient<Database>;

/** One row of get_active_job_operations_by_location, the fields the rule reads. */
export type QueueOperation = {
  id: string;
  jobId: string;
  workCenterId: string | null;
  priority: number;
  operationStatus: string | null;
  jobOperationBatchId: string | null;
  batchReadableId: string | null;
  jobReadableId: string | null;
};

/** A work center's next job: the operations it covers and what the refusal names. */
export type NextUp = { operationIds: string[]; label: string };

type Card = {
  members: QueueOperation[];
  batchReadableId: string | null;
};

/**
 * Per work center, the first card by priority then id (the board's order)
 * whose every member is Ready and has no time on it. A batch is one card
 * (the `collapseBatches` rule) at its most urgent member's priority.
 */
export function nextUpByWorkCenter(
  operations: QueueOperation[],
  started: ReadonlySet<string>
): Map<string, NextUp> {
  const cardsByWorkCenter = new Map<string, Map<string, Card>>();
  for (const operation of operations) {
    if (!operation.workCenterId) continue;
    const batched = Boolean(
      operation.jobOperationBatchId && operation.batchReadableId
    );
    const key = batched
      ? `batch:${operation.jobOperationBatchId}`
      : `op:${operation.id}`;
    const cards =
      cardsByWorkCenter.get(operation.workCenterId) ?? new Map<string, Card>();
    cardsByWorkCenter.set(operation.workCenterId, cards);
    const card = cards.get(key);
    if (card) {
      card.members.push(operation);
    } else {
      cards.set(key, {
        members: [operation],
        batchReadableId: batched ? operation.batchReadableId : null
      });
    }
  }

  const result = new Map<string, NextUp>();
  for (const [workCenterId, cards] of cardsByWorkCenter) {
    const next = [...cards.values()]
      .map((card) => ({ ...card, ...queueCardKey(card.members) }))
      .sort(compareQueueCards)
      .find((card) =>
        card.members.every(
          (member) =>
            member.operationStatus === "Ready" && !started.has(member.id)
        )
      );
    if (!next) continue;
    result.set(workCenterId, {
      operationIds: next.members.map((member) => member.id),
      label:
        next.batchReadableId ?? next.members[0]?.jobReadableId ?? "Another job"
    });
  }
  return result;
}

/** No next job, time already on the operation, or the operation is next. */
export function nextJobAllows(
  next: NextUp | undefined,
  operationId: string,
  hasTime: boolean
): boolean {
  if (!next || hasTime) return true;
  return next.operationIds.includes(operationId);
}

/**
 * The operations among `operationIds` with any production event. A failed
 * read counts as no time (fail open).
 */
export async function startedOperationIds(
  client: Client,
  companyId: string,
  operationIds: string[]
): Promise<Set<string>> {
  const started = new Set<string>();
  if (operationIds.length === 0) return started;
  // Chunked so each PostgREST URL stays short.
  const reads = await Promise.all(
    chunkArray(operationIds, 150).map((chunk) =>
      client
        .from("productionEvent")
        .select("jobOperationId")
        .eq("companyId", companyId)
        .in("jobOperationId", chunk)
    )
  );
  for (const read of reads) {
    if (read.error) {
      log.warning("Could not read the operations' production events", {
        companyId,
        error: read.error
      });
      continue;
    }
    for (const row of read.data ?? []) started.add(row.jobOperationId);
  }
  return started;
}

/** What blocks a Start: the work center's next job, by readable id, and the work center. */
export type NextJobBlock = {
  nextJob: string;
  workCenterName: string;
  /** The next card's jobs and batch: a screen reloads when one is paused, cancelled or un-released. */
  jobIds: string[];
  batchIds: string[];
};

/** The refusal text for a block: `J000014 is next on PCB Lab`. */
export function nextJobMessage(block: NextJobBlock): string {
  return `${block.nextJob} is next on ${block.workCenterName}`;
}

/** `nextJobBlockFor` on its own reads, worded; null when Start is allowed. */
export async function nextJobRefusal(
  client: Client,
  permitted: (gate: PageGate) => boolean | Promise<boolean>,
  args: { companyId: string; jobOperationId: string }
): Promise<string | null> {
  const { companyId, jobOperationId } = args;
  const [settings, operation, events] = await Promise.all([
    client
      .from("companySettings")
      .select("requireNextJob")
      .eq("id", companyId)
      .maybeSingle(),
    client
      .from("jobOperation")
      .select("status, workCenterId, jobOperationBatchId")
      .eq("id", jobOperationId)
      .eq("companyId", companyId)
      .maybeSingle(),
    client
      .from("productionEvent")
      .select("id")
      .eq("companyId", companyId)
      .eq("jobOperationId", jobOperationId)
      .limit(1)
  ]);
  if (settings.error || operation.error || !operation.data) {
    log.warning("Could not read the next job setting or the operation", {
      companyId,
      jobOperationId,
      error: settings.error ?? operation.error
    });
    return null;
  }
  const { workCenterId } = operation.data;
  const workCenter = workCenterId
    ? await client
        .from("workCenter")
        .select("name, locationId")
        .eq("id", workCenterId)
        .eq("companyId", companyId)
        .maybeSingle()
    : null;
  const block = await nextJobBlockFor(client, permitted, {
    companyId,
    requireNextJob: settings.data?.requireNextJob === true,
    operation: { id: jobOperationId, ...operation.data },
    // A failed read counts as time (fail open).
    hasTime: !!events.error || (events.data ?? []).length > 0,
    workCenter: workCenter?.data ?? null
  });
  return block ? nextJobMessage(block) : null;
}

/**
 * An operation the next job never holds back: a Done or Canceled one, and one
 * (or its batch) with time on it.
 */
export function nextJobExempt(args: {
  operation: { status: string | null };
  hasTime: boolean;
  batchHasTime?: boolean;
}): boolean {
  const { status } = args.operation;
  return (
    status === "Done" ||
    status === "Canceled" ||
    args.hasTime ||
    args.batchHasTime === true
  );
}

/**
 * Why a Start is refused under "Workers must take the next job", or null, on
 * the setting, operation, time and work center the caller read. Allowed: the
 * setting off, a user who may set priorities, a Done or Canceled operation,
 * one with no work center, one (or its batch) with time on it, and the work
 * center's next job. Reads the batch's time only when `batchHasTime` is not given.
 */
export async function nextJobBlockFor(
  client: Client,
  permitted: (gate: PageGate) => boolean | Promise<boolean>,
  args: {
    companyId: string;
    requireNextJob: boolean;
    operation: {
      id: string;
      status: string | null;
      workCenterId: string | null;
      jobOperationBatchId: string | null;
    };
    /** The operation has a production event. */
    hasTime: boolean;
    batchHasTime?: boolean;
    /** The operation's planned work center; null when it could not be read. */
    workCenter: { name: string; locationId: string | null } | null;
  }
): Promise<NextJobBlock | null> {
  const { companyId, operation } = args;
  if (!args.requireNextJob) return null;
  if (await permitted({ "production.priorities": "Edit" })) return null;
  if (!operation.workCenterId || nextJobExempt(args)) return null;

  if (args.batchHasTime === undefined && operation.jobOperationBatchId) {
    const batchEvents = await client
      .from("productionEvent")
      .select("id")
      .eq("companyId", companyId)
      .eq("jobOperationBatchId", operation.jobOperationBatchId)
      .limit(1);
    if (batchEvents.error) {
      log.warning("Could not read the operation's time or work center", {
        companyId,
        jobOperationId: operation.id,
        error: batchEvents.error
      });
      return null;
    }
    if ((batchEvents.data ?? []).length > 0) return null;
  }

  return queueBlock(client, {
    companyId,
    jobOperationId: operation.id,
    workCenterId: operation.workCenterId,
    workCenter: args.workCenter
  });
}

/** The block once only the work center's queue can decide it. */
async function queueBlock(
  client: Client,
  args: {
    companyId: string;
    jobOperationId: string;
    workCenterId: string;
    workCenter: { name: string; locationId: string | null } | null;
  }
): Promise<NextJobBlock | null> {
  const { companyId, jobOperationId, workCenterId, workCenter } = args;
  if (!workCenter?.locationId) {
    log.warning("Could not read the operation's time or work center", {
      companyId,
      jobOperationId,
      error: null
    });
    return null;
  }

  const queue = await client.rpc("get_active_job_operations_by_location", {
    location_id: workCenter.locationId,
    work_center_ids: [workCenterId]
  });
  if (queue.error) {
    log.warning("Could not read the work center's queue", {
      companyId,
      workCenterId,
      error: queue.error
    });
    return null;
  }

  const rows = queue.data ?? [];
  const started = await startedOperationIds(
    client,
    companyId,
    rows.filter((row) => row.operationStatus === "Ready").map((row) => row.id)
  );
  return nextJobBlockOf({
    queue: rows,
    started,
    workCenterId,
    workCenterName: workCenter.name,
    jobOperationId
  });
}

/**
 * The block on `jobOperationId` from its work center's queue: null when the
 * work center has no next job or the operation is (in) it; else the next
 * card's label, jobs and batch.
 */
export function nextJobBlockOf(args: {
  queue: QueueOperation[];
  started: ReadonlySet<string>;
  workCenterId: string;
  workCenterName: string;
  jobOperationId: string;
}): NextJobBlock | null {
  const next = nextUpByWorkCenter(args.queue, args.started).get(
    args.workCenterId
  );
  if (!next || next.operationIds.includes(args.jobOperationId)) return null;
  const members = args.queue.filter((row) =>
    next.operationIds.includes(row.id)
  );
  return {
    nextJob: next.label,
    workCenterName: args.workCenterName,
    jobIds: [...new Set(members.map((row) => row.jobId))],
    batchIds: [
      ...new Set(members.flatMap((row) => row.jobOperationBatchId ?? []))
    ]
  };
}
