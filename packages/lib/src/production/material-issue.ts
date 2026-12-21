// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Material issued to a job operation, and the lots it would draw. One body
// for the MES's Issue dialog and scans (`apps/mes/app/services/issue.server.ts`)
// and the ERP's `production_issueJobMaterial`, `production_issueTrackedJobMaterial`
// and `production_getSuggestedIssueLots`.

import type { Database } from "@carbon/database";
import { getLocationTimeZone } from "@carbon/database";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  greedyFillAllocation,
  type SuggestedAllocationLot,
  sortLotsByPickMethod
} from "./issue-allocation";
import {
  abilityRefusal,
  type FloorRefusal,
  floorRefusal,
  type PostIssue,
  postingRefusal,
  type RuleBlock,
  unitRefusal
} from "./refusal";
import { resolveWorkUnit } from "./work-unit-resolve";

export type { SuggestedAllocationLot };

const log = getLogger("lib", "material-issue");

type Client = SupabaseClient<Database>;
type Caller = { companyId: string; userId: string };

/**
 * Where a job operation draws stock: its job's location and stock stripes, in
 * draw order (its project's stock first when the project has project stock,
 * then common stock). One read, plus one for a job charged to a project.
 * `error` is a failed read; the screens that only suggest read on without it.
 */
export async function getJobOperationIssueScope(
  client: SupabaseClient<Database>,
  args: { jobOperationId: string; companyId: string }
): Promise<{
  locationId: string | null;
  stripes: (string | null)[];
  error: unknown;
}> {
  const operation = await client
    .from("jobOperation")
    .select("job(locationId, projectId)")
    .eq("id", args.jobOperationId)
    .eq("companyId", args.companyId)
    .maybeSingle();
  const job = operation.data?.job;
  const project = job?.projectId
    ? await client
        .from("project")
        .select("projectStock")
        .eq("id", job.projectId)
        .eq("companyId", args.companyId)
        .maybeSingle()
    : null;
  return {
    locationId: job?.locationId ?? null,
    stripes: project?.data?.projectStock ? [job!.projectId, null] : [null],
    error: operation.error ?? project?.error ?? null
  };
}

/**
 * Available tracked entities for an item at a location, one row per entity, with
 * its bin, on-hand, and FEFO/FIFO order keys — for the shared TrackedEntityPicker.
 * `excludeLineside` drops lineside (work-center) bins; `excludeNonNettable` drops
 * non-nettable bins (a quarantine area); `excludeAllocated` nets out quantities
 * already allocated to other non-cancelled picking lines.
 */
export async function getAvailableTrackedEntities(
  client: SupabaseClient<Database>,
  args: {
    itemId: string;
    companyId: string;
    locationId: string;
    excludeLineside?: boolean;
    excludeNonNettable?: boolean;
    excludeAllocated?: boolean;
    excludeLineId?: string | null;
    sortMethod?: Database["public"]["Enums"]["pickMethodSortMethod"];
    // The stock stripes to list, in draw order: a project id, or null for
    // common stock. Common stock only when omitted.
    projectIds?: (string | null)[];
  }
) {
  return client.rpc("get_available_tracked_entities", {
    p_item_id: args.itemId,
    p_company_id: args.companyId,
    p_location_id: args.locationId,
    p_exclude_lineside: args.excludeLineside ?? false,
    p_exclude_allocated: args.excludeAllocated ?? false,
    p_exclude_line_id: args.excludeLineId ?? undefined,
    p_sort_method: args.sortMethod ?? undefined,
    // A null element is common stock; the generated type cannot say so.
    p_project_ids: args.projectIds as string[] | undefined,
    p_exclude_non_nettable: args.excludeNonNettable ?? false
  });
}

/**
 * The configured tracked-entity pick order for an item at a location, used as
 * the picker's default sort. Falls back to "Default" (smart) when unset.
 */
export async function getPickOrder(
  client: SupabaseClient<Database>,
  args: { itemId: string; locationId: string; companyId: string }
): Promise<Database["public"]["Enums"]["pickMethodSortMethod"]> {
  const { data, error } = await readPickOrder(client, args);
  // A picker still lists the lots in the default order.
  if (error) log.warning("Reading the pick order failed", { ...args, error });
  return data?.sortMethod ?? "Default";
}

function readPickOrder(
  client: SupabaseClient<Database>,
  args: { itemId: string; locationId: string; companyId: string }
) {
  return client
    .from("pickMethod")
    .select("sortMethod")
    .eq("itemId", args.itemId)
    .eq("locationId", args.locationId)
    .eq("companyId", args.companyId)
    .maybeSingle();
}

/**
 * On-the-fly batch/lot suggestion for issuing a single tracked material when no
 * picking list has allocated it — the same allocation the picking list would make,
 * computed per material. Sources the ordered, allocation-netted, warehouse-only
 * pool from `get_available_tracked_entities` honoring the item's `pickMethod`
 * sort, then greedily fills `quantity` across lots. Returns [] for non-tracked
 * items, zero/negative quantity, or when nothing is available.
 */
export async function getSuggestedAllocationForMaterial(
  client: SupabaseClient<Database>,
  args: Parameters<typeof readSuggestedAllocation>[1]
): Promise<SuggestedAllocationLot[]> {
  const { lots, error } = await readSuggestedAllocation(client, args);
  // A screen's suggestion only seeds the picker: the operator picks by hand.
  if (error) {
    log.warning("Suggesting lots failed", {
      companyId: args.companyId,
      itemId: args.itemId,
      error
    });
  }
  return lots;
}

/** `getSuggestedAllocationForMaterial`, with the read that failed as `error`. */
async function readSuggestedAllocation(
  client: SupabaseClient<Database>,
  args: {
    itemId: string;
    companyId: string;
    locationId: string;
    quantity: number;
    // The job's stock stripes, in draw order (getJobOperationIssueScope).
    // Common stock only when omitted.
    projectIds?: (string | null)[];
  }
): Promise<{ lots: SuggestedAllocationLot[]; error: unknown }> {
  if (args.quantity <= 0) return { lots: [], error: null };

  const pickOrder = await readPickOrder(client, {
    itemId: args.itemId,
    locationId: args.locationId,
    companyId: args.companyId
  });
  if (pickOrder.error) return { lots: [], error: pickOrder.error };
  const sortMethod = pickOrder.data?.sortMethod ?? "Default";

  const { data, error } = await getAvailableTrackedEntities(client, {
    itemId: args.itemId,
    companyId: args.companyId,
    locationId: args.locationId,
    excludeLineside: true,
    excludeNonNettable: true,
    excludeAllocated: true,
    sortMethod,
    projectIds: args.projectIds
  });
  if (error) return { lots: [], error };

  // Never suggest an expired lot. FEFO puts the earliest expiry FIRST, so with
  // expired stock on hand the greedy fill would suggest exactly the lots the
  // issue modal refuses to offer (expiredEntityPolicy 'Block' drops them from
  // the options), netting the seed to nothing. An expired lot is never the
  // "correct batch to use" — skip them regardless of policy.
  const today = datetime
    .today(await getLocationTimeZone(client, args.locationId, args.companyId))
    .toString();
  const unexpired = data.filter(
    (row) => !row.expirationDate || row.expirationDate >= today
  );

  // Sort in the app: the RPC's internal ORDER BY is not guaranteed through
  // PostgREST (SQL-function inlining), so ordering is authoritative here.
  const ordered = sortLotsByPickMethod(
    unexpired.map((row) => ({
      trackedEntityId: row.trackedEntityId,
      readableId: row.readableId,
      availableQuantity: Number(row.availableQuantity ?? 0),
      expirationDate: row.expirationDate,
      createdAt: row.createdAt,
      storageUnitId: row.storageUnitId,
      storageUnitName: row.storageUnitName
    })),
    sortMethod
  );

  return { lots: greedyFillAllocation(ordered, args.quantity), error: null };
}

/**
 * The lots an issue of `quantity` of a tracked item to a job operation would
 * draw: the job's own location and stock stripes, the item's pick order
 * (FEFO, FIFO), never an expired or allocated lot. Empty when nothing is in
 * stock there; a failed read is refused, never read as no stock.
 */
export async function suggestIssueLots(
  client: Client,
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
  const suggested = await readSuggestedAllocation(client, {
    itemId: args.itemId,
    companyId: args.companyId,
    locationId: scope.locationId,
    quantity: args.quantity,
    projectIds: scope.stripes
  });
  if (suggested.error) {
    return floorRefusal("internal", "Failed to read the lots in stock", {
      cause: suggested.error
    });
  }
  return { ok: true, lots: suggested.lots };
}

export type IssueDeps = {
  /** Reads the gates (service role); every read is scoped to the company. */
  serviceRole: Client;
  post: PostIssue;
  /** `workCenterMaterialBlock` from `@carbon/ee/rules.server`, bound to its client. */
  ruleBlock: (args: {
    jobOperationId: string;
    itemId: string;
    quantity: number;
    workCenterId: string | null;
    surface: "materialIssue" | "materialReceive";
    acknowledged: boolean;
  }) => Promise<RuleBlock | null>;
};

/** A blocking rule set as a refusal; the first violation is its message. */
export function ruleBlockRefusal(ruleBlock: RuleBlock): FloorRefusal {
  return floorRefusal(
    "rule",
    ruleBlock.violations[0]?.message ?? "A work-center rule blocks this",
    { code: "RuleBlocked", ruleBlock }
  );
}

/**
 * Issues an untracked material to a job operation (or returns it, with a
 * positive adjustment), behind the gates every caller shares: the operation
 * is the company's, the operator's ability, and the work center's rules
 * (refused with code `RuleBlocked` until `acknowledged`).
 */
export async function issueUntrackedMaterial(
  deps: IssueDeps,
  { companyId, userId }: Caller,
  input: {
    jobOperationId: string;
    itemId: string;
    materialId?: string;
    jobOperationStepId?: string;
    quantity: number;
    adjustmentType: "Set Quantity" | "Positive Adjmt." | "Negative Adjmt.";
    acknowledged?: boolean;
    /** Refuse an issue above what the job requires (an item scan). */
    refuseOverIssue?: boolean;
  }
): Promise<{ ok: true } | FloorRefusal> {
  const { jobOperationId, itemId, quantity, adjustmentType } = input;

  const operation = await deps.serviceRole
    .from("jobOperation")
    .select("workCenterId")
    .eq("id", jobOperationId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (operation.error) {
    return floorRefusal("internal", "Failed to read the job operation", {
      cause: operation.error
    });
  }
  if (!operation.data) {
    return floorRefusal("notFound", "Job operation not found");
  }

  const ability = await abilityRefusal(deps.serviceRole, {
    operationId: jobOperationId,
    employeeId: userId,
    companyId
  });
  if (ability) return ability;

  const blocked = await deps.ruleBlock({
    jobOperationId,
    itemId,
    quantity,
    workCenterId: operation.data.workCenterId,
    surface:
      adjustmentType === "Positive Adjmt."
        ? "materialReceive"
        : "materialIssue",
    acknowledged: input.acknowledged ?? false
  });
  if (blocked) return ruleBlockRefusal(blocked);

  const issued = await deps.post({
    type: "partToOperation",
    id: jobOperationId,
    itemId,
    materialId: input.materialId,
    jobOperationStepId: input.jobOperationStepId,
    quantity,
    adjustmentType,
    refuseOverIssue: input.refuseOverIssue
  });
  if (issued.error) {
    return postingRefusal(issued.error, "Failed to issue material");
  }
  return { ok: true };
}

/**
 * Issues serial or batch tracked material into a unit at a job operation:
 * the operation's open unit (a serial part names it; see `resolveWorkUnit`),
 * the operator's ability, then the posting, which refuses an issue past the
 * material's requirement (code `OverIssue`) unless `allowOverIssue`.
 */
export async function issueTrackedMaterial(
  deps: Pick<IssueDeps, "serviceRole" | "post">,
  { companyId, userId }: Caller,
  input: {
    jobOperationId: string;
    materialId?: string;
    itemId?: string;
    /** The unit or lot the material goes into. */
    parentTrackedEntityId?: string;
    children: { trackedEntityId: string; quantity: number }[];
    jobOperationStepId?: string;
    unitNumber?: number;
    overrideExpired?: boolean;
    overrideReason?: string;
    allowOverIssue?: boolean;
  }
): Promise<
  | {
      ok: true;
      splitEntities: unknown[];
      warning: string | undefined;
    }
  | FloorRefusal
> {
  const { jobOperationId } = input;
  const work = await resolveWorkUnit({
    client: deps.serviceRole,
    companyId,
    operationId: jobOperationId,
    requestedUnitId: input.parentTrackedEntityId,
    mode: "require"
  });
  if (work.kind === "refuse") return unitRefusal(work);
  const parentTrackedEntityId =
    work.kind === "unit" ? work.unitId : input.parentTrackedEntityId;
  if (!parentTrackedEntityId) {
    return floorRefusal("rule", "Name the unit or lot the material goes into", {
      code: "UnitRequired"
    });
  }

  const ability = await abilityRefusal(deps.serviceRole, {
    operationId: jobOperationId,
    employeeId: userId,
    companyId
  });
  if (ability) return ability;

  const issued = await deps.post({
    type: "trackedEntitiesToOperation",
    materialId: input.materialId,
    jobOperationId,
    itemId: input.itemId,
    parentTrackedEntityId,
    children: input.children,
    jobOperationStepId: input.jobOperationStepId,
    unitNumber: input.unitNumber,
    overrideExpired: input.overrideExpired,
    overrideReason: input.overrideReason,
    allowOverIssue: input.allowOverIssue
  });
  if (issued.error) {
    return postingRefusal(issued.error, "Failed to issue material");
  }

  // No label print on issue: the split child is CONSUMED (it departed into the
  // job) and consumed portions get no label; the surviving lineside entity
  // keeps its existing label.
  const splitEntities = issued.data?.splitEntities;
  const warning = issued.data?.warning;
  return {
    ok: true,
    splitEntities: Array.isArray(splitEntities) ? splitEntities : [],
    warning: typeof warning === "string" ? warning : undefined
  };
}
