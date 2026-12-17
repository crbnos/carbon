// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Step order: whether a Start on an operation meets direct predecessors that
// are not finished, under the company's policy (Off, Warn, Block). The timer
// Start, the kanban Start and the MES screens share it.

import type { Database } from "@carbon/database";
import type { StepOrderPolicy } from "@carbon/database/step-order-policy";
import type { SupabaseClient } from "@supabase/supabase-js";

type Client = SupabaseClient<Database>;

/** A direct predecessor (`jobOperationDependency.dependsOnId`) as read. */
export type StepOrderStep = {
  id: string;
  description: string | null;
  order: number;
  status: string;
};

/** What a Start on the operation meets: the policy and the unfinished steps' names. */
export type StepOrderShortfall = {
  policy: Exclude<StepOrderPolicy, "Off">;
  steps: string[];
};

// A Canceled predecessor is finished too: nothing moves its dependents to
// Ready, so treating it as unfinished would block them for good (D9).
const FINISHED = new Set(["Done", "Canceled"]);
const NAMED = 3;

/** The policy a Start meets, or null when it is Off or the operation already has a production event (resuming is never gated). */
function gatingPolicy(
  policy: StepOrderPolicy,
  clocked: boolean
): StepOrderShortfall["policy"] | null {
  return policy === "Off" || clocked ? null : policy;
}

export function stepOrderDecision(args: {
  policy: StepOrderPolicy;
  /** The operation already has a production event. */
  clocked: boolean;
  predecessors: StepOrderStep[];
}): StepOrderShortfall | null {
  const policy = gatingPolicy(args.policy, args.clocked);
  if (!policy) return null;
  const { predecessors } = args;
  const steps = predecessors
    .filter((step) => !FINISHED.has(step.status))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    .map((step) => step.description?.trim() || "Unnamed step");
  return steps.length === 0 ? null : { policy, steps };
}

// "A", "A" and "B", "A", "B" and "C", "A", "B", "C" and 2 more steps.
function stepList(steps: string[]): string {
  const quoted = steps.slice(0, NAMED).map((step) => `"${step}"`);
  const more = steps.length - NAMED;
  if (more > 0) {
    return `${quoted.join(", ")} and ${more} more ${more === 1 ? "step" : "steps"}`;
  }
  if (quoted.length === 1) return quoted[0]!;
  return `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1)}`;
}

export function stepOrderRefusal(steps: string[]): string {
  return `Finish ${stepList(steps)} first`;
}

export function stepOrderWarning(steps: string[]): string {
  return `Started before ${stepList(steps)} ${steps.length === 1 ? "was" : "were"} finished`;
}

type ShortfallRead = {
  shortfall: StepOrderShortfall | null;
  error: unknown | null;
};

const NONE: ShortfallRead = { shortfall: null, error: null };

/**
 * What a Start meets before the predecessors are read: nothing while the gate
 * is off (Off, or time already on the operation), else a failed time read as
 * the error. Null when the predecessors decide.
 */
export function stepOrderBeforeRead(args: {
  policy: StepOrderPolicy;
  clocked: boolean;
  clockedError?: unknown;
}): ShortfallRead | null {
  if (!gatingPolicy(args.policy, args.clocked)) return NONE;
  if (args.clockedError) return { shortfall: null, error: args.clockedError };
  return null;
}

/**
 * The shortfall a Start on `operationId` meets, on the policy and time the
 * caller read: the operation's direct dependency rows and their operations'
 * statuses (`jobOperation.status` of the operation itself is not trusted: any
 * Start sets In Progress). A failed read, `clockedError` included, is
 * returned as `error`; the server Starts refuse on it.
 */
export async function stepOrderShortfallFor(
  client: Client,
  args: {
    companyId: string;
    operationId: string;
    policy: StepOrderPolicy;
    /** The operation has a production event; false when that read failed. */
    clocked: boolean;
    /** The failed read of the operation's production events. */
    clockedError?: unknown;
  }
): Promise<ShortfallRead> {
  const { companyId, operationId, policy, clocked } = args;
  const early = stepOrderBeforeRead(args);
  if (early) return early;
  const dependencies = await client
    .from("jobOperationDependency")
    .select("dependsOnId")
    .eq("operationId", operationId)
    .eq("companyId", companyId);
  if (dependencies.error) return { shortfall: null, error: dependencies.error };
  const dependsOnIds = (dependencies.data ?? []).map((row) => row.dependsOnId);
  if (dependsOnIds.length === 0) return NONE;
  const predecessors = await client
    .from("jobOperation")
    .select("id, description, order, status")
    .in("id", dependsOnIds)
    .eq("companyId", companyId);
  if (predecessors.error) {
    return { shortfall: null, error: predecessors.error };
  }
  return {
    shortfall: stepOrderDecision({
      policy,
      clocked,
      predecessors: predecessors.data ?? []
    }),
    error: null
  };
}
