// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A quantity completed at a job operation: the checks every completion runs
// (`checkCompletion`) and the serial or batch posting (`postTrackedCompletion`).
// One body for the MES's Log completed (`apps/mes/app/services/complete.server.ts`)
// and the ERP's `production_completeOperation` on a tracked item. An untracked
// completion records its quantity in each app's own way after the checks.

import type { Database } from "@carbon/database";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  abilityRefusal,
  type FloorRefusal,
  floorRefusal,
  type PostIssue,
  postingRefusal,
  unitRefusal
} from "./refusal";
import { getRequiredScanShortfall } from "./required-scans-read";
import { resolveWorkUnit, SELECT_UNIT_FIRST } from "./work-unit-resolve";

type Client = SupabaseClient<Database>;

export type CompletionOperation = {
  id: string;
  jobMakeMethodId: string | null;
  workCenterId: string | null;
};

export type CheckedCompletion = {
  ok: true;
  operation: CompletionOperation;
  /** `null`: the item is not tracked, or the caller sent no tracking. */
  trackingType: "Serial" | "Batch" | null;
  /** The serial unit, or the batch the caller named. */
  trackedEntityId: string | undefined;
  /** Good plus reworked quantity reaches the target with this completion. */
  willFinish: boolean;
};

/**
 * The checks a completion runs before its first write, in this order: the
 * operation is the company's, the unit (a serial completion names an open
 * unit; the server never picks one for it), the operator's ability, the
 * production events it links are the company's, and the required scans.
 */
export async function checkCompletion(
  serviceRole: Client,
  input: {
    companyId: string;
    userId: string;
    jobOperationId: string;
    quantity: number;
    /** What the caller completes: its form's tracking, or the item's. */
    trackingType?: "Serial" | "Batch";
    trackedEntityId?: string;
    productionEventIds?: string[];
  }
): Promise<CheckedCompletion | FloorRefusal> {
  const { companyId, jobOperationId } = input;
  const operation = await serviceRole
    .from("jobOperation")
    .select(
      "id, jobMakeMethodId, workCenterId, quantityComplete, quantityReworked, targetQuantity, operationQuantity"
    )
    .eq("id", jobOperationId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (operation.error) {
    return floorRefusal("internal", "Failed to fetch job operation", {
      cause: operation.error
    });
  }
  if (!operation.data) {
    return floorRefusal("notFound", "Job operation not found");
  }

  const work = await resolveWorkUnit({
    client: serviceRole,
    companyId,
    operationId: jobOperationId,
    requestedUnitId: input.trackedEntityId,
    mode: "require"
  });
  if (work.kind === "refuse") return unitRefusal(work);
  // A serial completion describes the unit the operator was viewing. A stale
  // or empty selection must not silently complete its only open sibling.
  if (
    work.kind === "unit" &&
    work.via !== "named" &&
    input.trackingType === "Serial"
  ) {
    return floorRefusal("rule", SELECT_UNIT_FIRST, { code: "UnitRequired" });
  }
  const trackingType =
    work.kind === "unit"
      ? ("Serial" as const)
      : input.trackingType === "Batch"
        ? ("Batch" as const)
        : null;
  const trackedEntityId =
    work.kind === "unit" ? work.unitId : input.trackedEntityId;
  // The posting would refuse a batch with no lot as a raw input error.
  if (trackingType === "Batch" && !trackedEntityId) {
    return floorRefusal("rule", "Name the batch to complete", {
      code: "UnitRequired"
    });
  }
  const ability = await abilityRefusal(serviceRole, {
    operationId: jobOperationId,
    employeeId: input.userId,
    companyId
  });
  if (ability) return ability;

  // The production event ids ride along into the productionQuantity row and
  // the issue call; RLS does not check a foreign key's tenant, so verify them.
  const eventIds = [...new Set(input.productionEventIds ?? [])];
  if (eventIds.length > 0) {
    const owned = await serviceRole
      .from("productionEvent")
      .select("id")
      .in("id", eventIds)
      .eq("companyId", companyId);
    if (owned.error) {
      return floorRefusal("internal", "Failed to read the production events", {
        cause: owned.error
      });
    }
    if (owned.data.length !== eventIds.length) {
      return floorRefusal("notFound", "Production event not found");
    }
  }

  const shortfall = await getRequiredScanShortfall(serviceRole, {
    companyId,
    jobOperationId,
    trackedEntityId,
    parentIsSerial: trackingType === "Serial",
    quantity: input.quantity
  });
  if (shortfall.message) {
    return shortfall.error
      ? floorRefusal("internal", shortfall.message, { cause: shortfall.error })
      : floorRefusal("rule", shortfall.message, { code: "ScansRequired" });
  }

  // Mirror the database's auto-Done predicate (sync_update_job_operation_quantities):
  // scrap does not count toward the target, only good and reworked quantity.
  const accounted =
    (operation.data.quantityComplete ?? 0) +
    (operation.data.quantityReworked ?? 0) +
    input.quantity;
  const target =
    operation.data.targetQuantity ?? operation.data.operationQuantity ?? 0;

  return {
    ok: true,
    operation: {
      id: operation.data.id,
      jobMakeMethodId: operation.data.jobMakeMethodId,
      workCenterId: operation.data.workCenterId
    },
    trackingType,
    trackedEntityId,
    willFinish: accounted >= target
  };
}

export type TrackedCompletionDeps = {
  post: PostIssue;
  /**
   * Sets the operation Done and runs what each app runs after it (posting
   * its time, returning picked material). The quantity is recorded already;
   * `warning` is a step after Done that failed.
   */
  finish: (
    jobOperationId: string
  ) => Promise<{ ok: true; warning: string | null } | FloorRefusal>;
  /** Prints the completed unit's label at the first or last operation. */
  printLabel?: (args: {
    trackedEntityId: string;
    operation: CompletionOperation;
  }) => Promise<unknown>;
};

/**
 * Posts a serial or batch completion that `checkCompletion` passed: the
 * quantity is recorded on the unit or lot and its materials are issued, the
 * label is printed, and the operation is finished when it reaches its target.
 */
export async function postTrackedCompletion(
  deps: TrackedCompletionDeps,
  checked: CheckedCompletion & {
    trackingType: "Serial" | "Batch";
    trackedEntityId: string;
  },
  input: {
    quantity: number;
    notes?: string;
    setupProductionEventId?: string;
    laborProductionEventId?: string;
    machineProductionEventId?: string;
  }
): Promise<
  | {
      ok: true;
      done: boolean;
      newTrackedEntityId: string | undefined;
      warning: string | null;
    }
  | FloorRefusal
> {
  const { operation, trackedEntityId } = checked;
  const posted = await deps.post({
    type:
      checked.trackingType === "Serial"
        ? "jobOperationSerialComplete"
        : "jobOperationBatchComplete",
    jobOperationId: operation.id,
    trackedEntityId,
    quantity: input.quantity,
    notes: input.notes,
    setupProductionEventId: input.setupProductionEventId,
    laborProductionEventId: input.laborProductionEventId,
    machineProductionEventId: input.machineProductionEventId
  });
  if (posted.error) {
    return postingRefusal(posted.error, "Failed to complete job operation");
  }
  const newTrackedEntityId =
    typeof posted.data?.newTrackedEntityId === "string"
      ? posted.data.newTrackedEntityId
      : undefined;

  await deps.printLabel?.({ trackedEntityId, operation });

  if (!checked.willFinish) {
    return { ok: true, done: false, newTrackedEntityId, warning: null };
  }
  const finished = await deps.finish(operation.id);
  if (!finished.ok) return finished;
  return {
    ok: true,
    done: true,
    newTrackedEntityId,
    warning: finished.warning
  };
}
