// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database, Json } from "@carbon/database";
import {
  activeJobStatuses,
  fetchAllByIds,
  getCompanyTimeZone
} from "@carbon/database";
import {
  type Kysely,
  type KyselyDatabase,
  type KyselyTx,
  withTransaction
} from "@carbon/database/client";
import { round } from "@carbon/database/precision";
import { findStoredContentTypes } from "@carbon/database/storage-objects";
import { getCompanyPrivateBucket, storage } from "@carbon/files";
import { notFoundResponse } from "@carbon/lib/production/event-writes";
import type { WorkSource } from "@carbon/lib/telemetry";
import { trackWorkEvent } from "@carbon/lib/telemetry";
import { raiseMoment } from "@carbon/lib/workflows";
import { getLogger } from "@carbon/logger";
import type { JSONContent } from "@carbon/react";
import { async } from "@carbon/utils/async";
import { type FlatTree, flattenTree, generateBomIds } from "@carbon/utils/bom";
import { datetime } from "@carbon/utils/datetime";
import { isUniqueViolation } from "@carbon/utils/errors";
import {
  checkStepFiles,
  hasRequiredPhoto,
  isCurrentStepFile,
  type StepFileInput,
  type StepFileToStore,
  submittedStepFiles
} from "@carbon/utils/photo-captures";
import { requireAffected } from "@carbon/utils/require-affected";
import type { TrackedActivityAttributes } from "@carbon/utils/types";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import { erpPosting } from "#/services/erp";
import { materialStockShortages } from "#/utils/materialStock";
import { sanitize } from "#/utils/supabase";
import {
  batchRequiredScanMessage,
  firstOpenOperationIds,
  issuedByJobMaterial,
  netTrackedInputs,
  requiredScanMessage,
  requiredScanShortfall
} from "#/utils/trackedMaterials";
import { getPickedQuantitiesByJobMaterial } from "./inventory.service";
import type {
  batchStepRecordsValidator,
  nonScrapQuantityValidator,
  scrapQuantityValidator,
  stepRecordValidator
} from "./models";
import { inspectionFailedResult } from "./models";
import { planStepBackflush } from "./step-backflush";
import type {
  BaseOperationWithDetails,
  Job,
  LiveStorageUnit,
  StorageItem
} from "./types";

const log = getLogger("mes", "operations");

// The ability gate and the unit reads live in @carbon/lib, so the ERP's API
// Start and End run them too (`startOperationTimer`).
export {
  type AbilityShortfall,
  abilityBlockRefusal,
  getAbilityShortfall,
  type ProcessAbilityPolicy
} from "@carbon/lib/production/ability";
export type { SerialEntityForSelection } from "@carbon/lib/production/shop-floor";
export {
  getOperationUnitAxis,
  getTrackedEntitiesForOperation
} from "@carbon/lib/production/work-unit-resolve";

// The jobMaterialStep `quantity` column ships with a migration that only runs
// on main — previews (and the prod window between app deploy and migration) run
// this code against the pre-migration schema. PostgREST fails the whole select
// on an unknown column, so callers fall back to the quantity-less query.
// 42703 = Postgres undefined_column; PGRST204 = PostgREST schema-cache miss.
function isMissingQuantityColumn(
  error: { code?: string; message?: string } | null
) {
  return error?.code === "42703" || error?.code === "PGRST204";
}

export async function getOpenJobs(
  client: SupabaseClient<Database>,
  args: { companyId: string; locationId: string }
) {
  // Floor rule: an operation in a Released (Active/Completing) batch is
  // floor-visible even when its own job is not released yet, so the jobs
  // list widens to include those member jobs alongside the released ones.
  const memberJobs = await client
    .from("jobOperation")
    .select("jobId, jobOperationBatch!inner(status)")
    .eq("companyId", args.companyId)
    .in("jobOperationBatch.status", ["Active", "Completing"]);

  const memberJobIds = [
    ...new Set((memberJobs.data ?? []).map((op) => op.jobId))
  ];

  let query = client
    .from("jobs")
    .select(
      "id, jobId, status, itemReadableIdWithRevision, name, quantity, quantityComplete, dueDate, deadlineType, assignee, jobMakeMethodId"
    )
    .eq("companyId", args.companyId)
    .eq("locationId", args.locationId);

  if (memberJobIds.length > 0) {
    // PostgREST `in` lists inside `.or()` quote each value — "In Progress"
    // contains a space.
    const statuses = activeJobStatuses.map((s) => `"${s}"`).join(",");
    const ids = memberJobIds.map((id) => `"${id}"`).join(",");
    query = query.or(`status.in.(${statuses}),id.in.(${ids})`);
  } else {
    query = query.in("status", [...activeJobStatuses]);
  }

  return query.order("jobId", { ascending: true });
}

/**
 * The work centers each job still has work at: a job is pertinent to a station
 * while one of its operations there is not Done or Canceled.
 */
export async function getOpenWorkCenterIdsByJob(
  client: SupabaseClient<Database>,
  args: { companyId: string; jobIds: string[] }
): Promise<Record<string, string[]>> {
  if (args.jobIds.length === 0) return {};

  const operations = await client
    .from("jobOperation")
    .select("jobId, workCenterId")
    .eq("companyId", args.companyId)
    .in("jobId", args.jobIds)
    .not("status", "in", "(Done,Canceled)")
    .not("workCenterId", "is", null);

  if (operations.error) {
    log.error("getOpenWorkCenterIdsByJob error", { error: operations.error });
    return {};
  }

  const byJob: Record<string, Set<string>> = {};
  for (const { jobId, workCenterId } of operations.data) {
    if (!workCenterId) continue;
    (byJob[jobId] ??= new Set()).add(workCenterId);
  }
  return Object.fromEntries(
    Object.entries(byJob).map(([jobId, ids]) => [jobId, [...ids]])
  );
}

export async function getWorkCenterOptionsByLocation(
  client: SupabaseClient<Database>,
  args: { companyId: string; locationId: string }
) {
  return client
    .from("workCenter")
    .select("id, name")
    .eq("companyId", args.companyId)
    .eq("locationId", args.locationId)
    .eq("active", true)
    .order("name", { ascending: true });
}

export async function getJobOperationBatch(
  client: SupabaseClient<Database>,
  batchId: string,
  companyId: string
) {
  const batch = await client
    .from("jobOperationBatch")
    .select("*, process(batchType)")
    .eq("id", batchId)
    .eq("companyId", companyId)
    .single();
  if (batch.error) return batch;
  // Only what the operation view's batch mode consumes: member planned times
  // (summed into the work-type toggle), completion pre-fill quantities, the
  // member's job id for the chip / completion table, and the due dates and
  // customers the batch's header summarizes.
  // @ts-ignore TS2589: the PostgREST select parse crosses the instantiation-depth limit
  const operations = await client
    .from("jobOperation")
    .select(
      "id, description, operationQuantity, quantityComplete, quantityScrapped, setupTime, setupUnit, laborTime, laborUnit, machineTime, machineUnit, jobMakeMethodId, jobMakeMethod(requiresBatchTracking, itemId, item(readableIdWithRevision, name, thumbnailPath, type)), job(jobId, status, deadlineType, dueDate, customer(name))"
    )
    .eq("jobOperationBatchId", batchId)
    .eq("companyId", companyId)
    .order("jobId", { referencedTable: "job", ascending: true });

  // Batch-tracked outputs: each member's WIP entity (finalized as the produced
  // lot at completion) and its current batch number, for the completion form's
  // per-member batch-number field.
  const makeMethodIds = [
    ...new Set(
      (operations.data ?? [])
        .map((o) => o.jobMakeMethodId)
        .filter(Boolean) as string[]
    )
  ];
  const entities = makeMethodIds.length
    ? await client
        .from("trackedEntity")
        .select("id, readableId, attributes, createdAt")
        .in("attributes->>Job Make Method", makeMethodIds)
        .eq("companyId", companyId)
        // Unit-axis order — see getTrackedEntitiesByMakeMethodId.
        .order("createdAt", { ascending: true })
        .order("readableId", { ascending: true })
        .order("id", { ascending: true })
    : { data: [], error: null };
  const entityByMakeMethod = new Map<
    string,
    { id: string; readableId: string | null }
  >();
  for (const e of entities.data ?? []) {
    const makeMethodId =
      e.attributes !== null &&
      typeof e.attributes === "object" &&
      "Job Make Method" in e.attributes
        ? (e.attributes["Job Make Method"] as string)
        : null;
    if (makeMethodId && !entityByMakeMethod.has(makeMethodId)) {
      entityByMakeMethod.set(makeMethodId, {
        id: e.id,
        readableId: e.readableId
      });
    }
  }

  return {
    data: {
      ...batch.data,
      operations: (operations.data ?? []).map((o) => {
        const entity = o.jobMakeMethodId
          ? entityByMakeMethod.get(o.jobMakeMethodId)
          : undefined;
        return {
          ...o,
          requiresBatchTracking:
            o.jobMakeMethod?.requiresBatchTracking ?? false,
          itemId: o.jobMakeMethod?.itemId ?? null,
          trackedEntityId: entity?.id ?? null,
          batchNumber: entity?.readableId ?? null
        };
      })
    },
    // The entities carry the planned lot numbers — completion must not run
    // on a batch whose lots could not be read.
    error: operations.error ?? entities.error
  };
}

export type JobOperationBatch = NonNullable<
  Awaited<ReturnType<typeof getJobOperationBatch>>["data"]
>;

export async function getTrackedEntitiesByJobMakeMethodIds(
  client: SupabaseClient<Database>,
  jobMakeMethodIds: string[],
  companyId: string
) {
  if (jobMakeMethodIds.length === 0) return {};
  const result = await client
    .from("trackedEntity")
    .select("readableId, attributes")
    .in("attributes->>Job Make Method", jobMakeMethodIds)
    .eq("companyId", companyId);

  if (!result.data) return {};

  return result.data.reduce<Record<string, string>>((acc, curr) => {
    if (
      curr.attributes !== null &&
      typeof curr.attributes === "object" &&
      "Job Make Method" in curr.attributes &&
      curr.readableId
    ) {
      acc[curr.attributes["Job Make Method"] as string] = curr.readableId;
    }
    return acc;
  }, {});
}

export async function getJobOperations(
  client: SupabaseClient<Database>,
  jobId: string
) {
  return client
    .from("jobOperation")
    .select(
      "*, jobOperationBatch(readableId, status), jobMakeMethod(parentMaterialId, item(readableIdWithRevision))"
    )
    .eq("jobId", jobId);
}

export async function getJobOperationDependencies(
  client: SupabaseClient<Database>,
  jobId: string
) {
  return client
    .from("jobOperationDependency")
    .select("operationId, dependsOnId")
    .eq("jobId", jobId);
}

/**
 * Is this the last operation of its make method's routing? Mirrors
 * the first-operation rule (`isFirstOperationOfMakeMethod`, work-unit.server):
 * "last" means no operation of the same make method depends on this one.
 *
 * Fails closed: an errored lookup reads as "not last".
 */
export async function isLastOperationOfMakeMethod(
  client: SupabaseClient<Database>,
  companyId: string,
  operationId: string,
  jobMakeMethodId: string
): Promise<boolean> {
  const nextDependency = await client
    .from("jobOperationDependency")
    .select(
      "operation:jobOperation!jobOperationDependency_operationId_fk!inner(jobMakeMethodId)"
    )
    .eq("dependsOnId", operationId)
    .eq("companyId", companyId)
    .eq("operation.jobMakeMethodId", jobMakeMethodId)
    .limit(1)
    .maybeSingle();
  return !nextDependency.error && !nextDependency.data;
}

const REQUIRED_SCAN_CHECK_FAILED = "Could not check the scanned parts";

/**
 * The first open operation of each of these make methods
 * (`firstOpenOperationIds`), read in one query. A failed read is returned as
 * the error, so the caller can refuse instead of reading "not first".
 */
export async function getFirstOpenOperationsOfMakeMethods(
  client: SupabaseClient<Database>,
  companyId: string,
  jobMakeMethodIds: string[]
): Promise<{ data: Set<string>; error: PostgrestError | null }> {
  if (jobMakeMethodIds.length === 0) return { data: new Set(), error: null };
  const operations = await client
    .from("jobOperation")
    .select("id, jobMakeMethodId, order")
    .in("jobMakeMethodId", jobMakeMethodIds)
    .eq("companyId", companyId)
    .not("status", "in", "(Done,Canceled)");
  if (operations.error) {
    return { data: new Set(), error: operations.error };
  }
  return { data: firstOpenOperationIds(operations.data ?? []), error: null };
}

/**
 * Is this the first open operation of its make method? A material with no
 * jobOperationId is consumed there. Fails closed: an errored lookup reads as
 * "not first", and the server's required-scan check refuses on its own read.
 */
export async function isFirstOpenOperationOfMakeMethod(
  client: SupabaseClient<Database>,
  companyId: string,
  operationId: string,
  jobMakeMethodId: string
): Promise<boolean> {
  const first = await getFirstOpenOperationsOfMakeMethods(client, companyId, [
    jobMakeMethodId
  ]);
  return !first.error && first.data.has(operationId);
}

/**
 * The tracked inputs still inside each unit, per job material, read with the
 * batch lineage RPCs (two calls for every unit). A failed read is returned as
 * the error.
 */
async function getIssuedByUnit(
  client: SupabaseClient<Database>,
  companyId: string,
  trackedEntityIds: string[]
): Promise<{ data: Map<string, Map<string, number>>; error: unknown }> {
  const data = new Map<string, Map<string, number>>();
  if (trackedEntityIds.length === 0) return { data, error: null };
  const [inputs, outputs] = await Promise.all([
    client.rpc("get_direct_descendants_of_tracked_entities_strict", {
      p_tracked_entity_ids: trackedEntityIds,
      p_company_id: companyId
    }),
    client.rpc("get_direct_ancestors_of_tracked_entities_strict", {
      p_tracked_entity_ids: trackedEntityIds,
      p_company_id: companyId
    })
  ]);
  if (inputs.error || outputs.error) {
    return { data, error: inputs.error ?? outputs.error };
  }
  const bySource = <T extends { sourceEntityId: string }>(rows: T[]) => {
    const grouped = new Map<string, T[]>();
    for (const row of rows) {
      const list = grouped.get(row.sourceEntityId) ?? [];
      list.push(row);
      grouped.set(row.sourceEntityId, list);
    }
    return grouped;
  };
  const inputsByUnit = bySource(inputs.data ?? []);
  const outputsByUnit = bySource(outputs.data ?? []);
  for (const trackedEntityId of trackedEntityIds) {
    data.set(
      trackedEntityId,
      issuedByJobMaterial(
        netTrackedInputs(
          inputsByUnit.get(trackedEntityId) ?? [],
          outputsByUnit.get(trackedEntityId) ?? []
        )
      )
    );
  }
  return { data, error: null };
}

export type RequiredScanCheck = {
  jobOperationId: string;
  /** Units this completion adds. Counted against the operation's
   *  `quantityIssued` when `serialUnits` is not given. */
  quantity: number;
  /** Serial units being completed: each unit counts only what was scanned
   *  into it. `null` is a unit with no id, which holds nothing. */
  serialUnits?: (string | null)[];
};

export type RequiredScanShortRow = {
  itemReadableId: string;
  issued: number;
  required: number;
};

/**
 * When the company requires tracked materials to be issued, the short parts
 * of each operation completion in `checks`, read with one query per table for
 * all of them. `data` is empty when the setting is off. A failed read returns
 * `error`, and the caller refuses with `REQUIRED_SCAN_CHECK_FAILED`.
 */
async function getRequiredScanShortfalls(
  client: SupabaseClient<Database>,
  companyId: string,
  checks: RequiredScanCheck[]
): Promise<{
  data: { jobOperationId: string; rows: RequiredScanShortRow[] }[];
  error: unknown | null;
}> {
  const fail = (what: string, error: unknown) => {
    log.error("getRequiredScanShortfall: a read failed", {
      read: what,
      companyId,
      jobOperationIds: checks.map((check) => check.jobOperationId),
      error
    });
    return { data: [], error };
  };

  if (checks.length === 0) return { data: [], error: null };

  const settings = await client
    .from("companySettings")
    .select("requireTrackedMaterialsIssued")
    .eq("id", companyId)
    .maybeSingle();
  if (settings.error) return fail("reading company settings", settings.error);
  if (!settings.data?.requireTrackedMaterialsIssued) {
    return { data: [], error: null };
  }

  const operationIds = [
    ...new Set(checks.map((check) => check.jobOperationId))
  ];
  const operations = await client
    .from("jobOperation")
    .select("id, jobMakeMethodId, quantityComplete")
    .in("id", operationIds)
    .eq("companyId", companyId);
  if (operations.error) {
    return fail("reading the job operations", operations.error);
  }
  if ((operations.data ?? []).length !== operationIds.length) {
    return fail(
      "reading the job operations",
      new Error("Job operation not found")
    );
  }
  const operationById = new Map(
    operations.data.map((operation) => [operation.id, operation])
  );
  // Materials belong to a make method; an operation outside one consumes none.
  const makeMethodIds = [
    ...new Set(
      operations.data
        .map((operation) => operation.jobMakeMethodId)
        .filter((id): id is string => Boolean(id))
    )
  ];
  if (makeMethodIds.length === 0) return { data: [], error: null };

  const serialUnitIds = [
    ...new Set(
      checks.flatMap((check) =>
        (check.serialUnits ?? []).filter((id): id is string => Boolean(id))
      )
    )
  ];

  const [materials, firstOpenOperations, issuedByUnit] = await Promise.all([
    // Paged: a batch's members can hold more tracked materials than the row
    // cap, and a truncated read would let a unit through without its scans.
    fetchAllByIds(makeMethodIds, (batch) =>
      client
        .from("jobMaterial")
        .select(
          "id, itemId, jobMakeMethodId, jobOperationId, requiresSerialTracking, requiresBatchTracking, quantity, quantityIssued"
        )
        .in("jobMakeMethodId", batch)
        .eq("companyId", companyId)
        .or("requiresSerialTracking.eq.true,requiresBatchTracking.eq.true")
        .order("id")
    ),
    getFirstOpenOperationsOfMakeMethods(client, companyId, makeMethodIds),
    getIssuedByUnit(client, companyId, serialUnitIds)
  ]);
  if (materials.error) {
    return fail("reading tracked materials", materials.error);
  }
  if (firstOpenOperations.error) {
    return fail("reading the open operations", firstOpenOperations.error);
  }
  if (issuedByUnit.error) {
    return fail("reading the scanned parts", issuedByUnit.error);
  }

  const shortfalls = checks.map((check) => {
    const operation = operationById.get(check.jobOperationId)!;
    if (!operation.jobMakeMethodId) {
      return { jobOperationId: check.jobOperationId, short: [] };
    }
    const short = requiredScanShortfall({
      materials: (materials.data ?? []).filter(
        (material) => material.jobMakeMethodId === operation.jobMakeMethodId
      ),
      operationId: check.jobOperationId,
      jobMakeMethodId: operation.jobMakeMethodId,
      isFirstOpenOperation: firstOpenOperations.data.has(check.jobOperationId),
      units: check.serialUnits
        ? {
            kind: "serial",
            issuedByUnit: check.serialUnits.map(
              (id) => (id ? issuedByUnit.data.get(id) : undefined) ?? new Map()
            )
          }
        : {
            kind: "operation",
            unitsAfterCompletion:
              (operation.quantityComplete ?? 0) + check.quantity
          }
    });
    return { jobOperationId: check.jobOperationId, short };
  });

  const itemIds = [
    ...new Set(
      shortfalls.flatMap(({ short }) => short.map((row) => row.material.itemId))
    )
  ];
  if (itemIds.length === 0) {
    return {
      data: shortfalls.map(({ jobOperationId }) => ({
        jobOperationId,
        rows: []
      })),
      error: null
    };
  }
  const items = await client
    .from("item")
    .select("id, readableId, readableIdWithRevision")
    .in("id", itemIds)
    .eq("companyId", companyId);
  if (items.error) return fail("reading item ids", items.error);
  const readableIdById = new Map(
    (items.data ?? []).map((item) => [
      item.id,
      item.readableIdWithRevision ?? item.readableId
    ])
  );

  return {
    data: shortfalls.map(({ jobOperationId, short }) => ({
      jobOperationId,
      rows: short.map((row) => ({
        itemReadableId:
          readableIdById.get(row.material.itemId) ?? row.material.itemId,
        issued: row.issued,
        required: row.required
      }))
    })),
    error: null
  };
}

/**
 * When the company requires tracked materials to be issued, the message that
 * refuses completing units of an operation whose serial or batch materials
 * are not yet scanned in. `message` is null when completion may go ahead. A
 * failed read refuses with a generic message rather than letting the unit
 * through.
 *
 * A serial parent counts what was scanned into each unit: `trackedEntityIds`
 * (several units, an inspection lot) or `trackedEntityId` (one unit). A batch
 * or untracked parent counts the operation's `quantityIssued` for
 * `quantityComplete + quantity` units.
 */
export async function getRequiredScanShortfall(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    jobOperationId: string;
    trackedEntityId?: string;
    trackedEntityIds?: string[];
    parentIsSerial: boolean;
    quantity: number;
  }
): Promise<{ message: string | null; error: unknown | null }> {
  const result = await getRequiredScanShortfalls(client, args.companyId, [
    {
      jobOperationId: args.jobOperationId,
      quantity: args.quantity,
      serialUnits: args.parentIsSerial
        ? (args.trackedEntityIds ?? [args.trackedEntityId ?? null])
        : undefined
    }
  ]);
  if (result.error) {
    return { message: REQUIRED_SCAN_CHECK_FAILED, error: result.error };
  }
  return {
    message: requiredScanMessage(result.data[0]?.rows ?? []),
    error: null
  };
}

/**
 * The required-scan gate for a batch completion: every member is checked in
 * one set of reads, and the message names each member that is short by its
 * `label`. A batch issues a member's material against the member's
 * `jobMaterial.quantityIssued`, never into one serial unit, so every member
 * counts the operation's `quantityIssued`, serial-tracked members included.
 */
export async function getBatchRequiredScanShortfall(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    members: { jobOperationId: string; quantity: number; label: string }[];
  }
): Promise<{ message: string | null; error: unknown | null }> {
  const result = await getRequiredScanShortfalls(
    client,
    args.companyId,
    args.members.map((member) => ({
      jobOperationId: member.jobOperationId,
      quantity: member.quantity
    }))
  );
  if (result.error) {
    return { message: REQUIRED_SCAN_CHECK_FAILED, error: result.error };
  }
  return {
    message: batchRequiredScanMessage(
      args.members.map((member, index) => ({
        label: member.label,
        rows: result.data[index]?.rows ?? []
      }))
    ),
    error: null
  };
}

export async function getUpstreamOperations(
  client: SupabaseClient<Database>,
  operationId: string
) {
  const operation = await client
    .from("jobOperation")
    .select("jobId")
    .eq("id", operationId)
    .single();

  if (operation.error) return { data: [], error: operation.error };

  const deps = await client
    .from("jobOperationDependency")
    .select("operationId, dependsOnId")
    .eq("jobId", operation.data.jobId);

  if (deps.error) return { data: [], error: deps.error };

  // Build adjacency list: operationId → [operations it depends on]
  const dependsOn = new Map<string, string[]>();
  for (const dep of deps.data) {
    const existing = dependsOn.get(dep.operationId) ?? [];
    existing.push(dep.dependsOnId);
    dependsOn.set(dep.operationId, existing);
  }

  // BFS backwards from operationId to find all ancestors
  const ancestors = new Set<string>();
  const queue: string[] = [...(dependsOn.get(operationId) ?? [])];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (ancestors.has(current)) continue;
    ancestors.add(current);
    for (const predecessor of dependsOn.get(current) ?? []) {
      queue.push(predecessor);
    }
  }

  if (ancestors.size === 0) return { data: [], error: null };

  return client
    .from("jobOperation")
    .select(
      "id, processId, description, order, status, reworkId, jobMakeMethod(item(name))"
    )
    .in("id", Array.from(ancestors))
    .order("order", { ascending: true });
}

/**
 * The record's step files go with it (the foreign key cascades). Their
 * storage objects are then unreferenced, and the nightly cleanup removes them.
 */
export async function deleteAttributeRecord(
  client: SupabaseClient<Database>,
  args: { id: string; companyId: string; userId: string }
) {
  return requireAffected(
    client
      .from("jobOperationStepRecord")
      .delete()
      .eq("id", args.id)
      .eq("companyId", args.companyId)
      .eq("createdBy", args.userId)
      .select("id")
  );
}

type StepRecordFiles = {
  stepRecordId: string;
  files: StepFileToStore[];
  // The step's current list: a file for a view it no longer has is history.
  photoCaptures: unknown;
};

/**
 * Makes each record's step files the list given. A file kept with the same
 * path and photo capture keeps its row, so its createdBy and createdAt stand;
 * the rest are deleted and the new ones inserted. A file for a view the step
 * no longer lists is history and is left alone. A removed file's storage
 * object is left for the nightly cleanup, which removes unreferenced photos.
 * Call it after the records' upsert in the same transaction: the upsert holds
 * each record's row lock, so a second record of the same step waits.
 */
async function writeStepFiles(
  trx: KyselyTx,
  args: { companyId: string; userId: string; records: StepRecordFiles[] }
): Promise<void> {
  if (args.records.length === 0) return;
  const key = (stepRecordId: string, path: string, photoCaptureId: unknown) =>
    `${stepRecordId}\n${path}\n${photoCaptureId ?? ""}`;

  const existing = await trx
    .selectFrom("jobOperationStepRecordFile")
    .select(["id", "stepRecordId", "path", "photoCaptureId", "sortOrder"])
    .where(
      "stepRecordId",
      "in",
      args.records.map((record) => record.stepRecordId)
    )
    .where("companyId", "=", args.companyId)
    .execute();
  const photoCapturesByRecord = new Map(
    args.records.map((record) => [record.stepRecordId, record.photoCaptures])
  );
  // Only the files of the step's current views are this record's to change.
  const managed = existing.filter((file) =>
    isCurrentStepFile(
      photoCapturesByRecord.get(file.stepRecordId),
      file.photoCaptureId
    )
  );

  const wanted = new Map(
    args.records.flatMap((record) =>
      record.files.map(
        (file) =>
          [
            key(record.stepRecordId, file.path, file.photoCaptureId),
            file
          ] as const
      )
    )
  );
  const existingKeys = new Set(
    existing.map((file) =>
      key(file.stepRecordId, file.path, file.photoCaptureId)
    )
  );

  const removed = managed.filter(
    (file) =>
      !wanted.has(key(file.stepRecordId, file.path, file.photoCaptureId))
  );
  const renumbered = managed.flatMap((file) => {
    const next = wanted.get(
      key(file.stepRecordId, file.path, file.photoCaptureId)
    );
    return next && next.sortOrder !== file.sortOrder
      ? [{ id: file.id, sortOrder: next.sortOrder }]
      : [];
  });
  const inserted = args.records.flatMap((record) =>
    record.files
      .filter(
        (file) =>
          !existingKeys.has(
            key(record.stepRecordId, file.path, file.photoCaptureId)
          )
      )
      .map((file) => ({
        stepRecordId: record.stepRecordId,
        photoCaptureId: file.photoCaptureId,
        label: file.label,
        path: file.path,
        fileName: file.fileName,
        contentType: file.contentType,
        sortOrder: file.sortOrder,
        companyId: args.companyId,
        createdBy: args.userId
      }))
  );

  // Delete first: a new photo for a photo capture takes the unique slot the
  // replaced one held.
  if (removed.length > 0) {
    await trx
      .deleteFrom("jobOperationStepRecordFile")
      .where(
        "id",
        "in",
        removed.map((file) => file.id)
      )
      .where("companyId", "=", args.companyId)
      .execute();
  }
  if (renumbered.length > 0) {
    await trx
      .updateTable("jobOperationStepRecordFile")
      .set((eb) => {
        const [first, ...rest] = renumbered;
        const sortOrder = rest
          .reduce(
            (cases, file) =>
              cases.when("id", "=", file.id).then(file.sortOrder),
            eb.case().when("id", "=", first.id).then(first.sortOrder)
          )
          .else(eb.ref("sortOrder"))
          .end();
        return {
          sortOrder,
          updatedBy: args.userId,
          updatedAt: datetime.timestamp()
        };
      })
      .where(
        "id",
        "in",
        renumbered.map((file) => file.id)
      )
      .where("companyId", "=", args.companyId)
      .execute();
  }
  if (inserted.length > 0) {
    await trx
      .insertInto("jobOperationStepRecordFile")
      .values(inserted)
      .execute();
  }
}

export async function finishJobOperation(
  client: SupabaseClient<Database>,
  args: {
    jobOperationId: string;
    userId: string;
    companyId: string;
  }
) {
  const result = await client.rpc("finish_mes_job_operation", {
    p_job_operation_id: args.jobOperationId,
    p_company_id: args.companyId,
    p_user_id: args.userId
  });

  if (!result.error && result.data.length === 0) {
    log.warning("finishJobOperation: job operation not found in company", {
      companyId: args.companyId,
      jobOperationId: args.jobOperationId
    });
    return notFoundResponse("Job operation not found");
  }

  if (!result.error) {
    // As the system: every caller passes the service role. A posting that
    // fails or is skipped is logged in postEventTime; onError catches the
    // query.
    async.background(
      async () => {
        const unposted = await client
          .from("productionEvent")
          .select("id")
          .eq("jobOperationId", args.jobOperationId)
          .not("endTime", "is", null)
          .eq("postedToGL", false);
        if (unposted.error) throw unposted.error;
        if (unposted.data.length === 0) return;

        const caller = { companyId: args.companyId, userId: args.userId };
        await async.map(
          unposted.data,
          (event) => postEventTime(caller, event.id),
          { concurrency: 4 }
        );
      },
      (error) =>
        log.error("finishJobOperation: posting production events failed", {
          companyId: args.companyId,
          jobOperationId: args.jobOperationId,
          error
        })
    );

    // The status='Done' write fires the sync_finish_job_operation trigger, which
    // completes the job to inventory (job.status → 'Completed') when this was the
    // last operation. Return any picked-but-unconsumed stock staged at lineside
    // back to its warehouse source — the SQL trigger can't run app code,
    // so we orchestrate it here.
    await returnPickedRemainders(client, args);
    const jobId = result.data[0]?.jobId;

    if (jobId) {
      await raiseMoment("production.jobOperationCompleted", {
        outputs: {
          job: { id: jobId },
          jobOperation: { id: args.jobOperationId },
          completedBy: { id: args.userId }
        },
        companyId: args.companyId,
        actorId: args.userId
      });

      // The status write above has no prior-status guard, so finishing an
      // already-Done operation writes again. The idempotency key is the
      // operation id, so the repeat collapses instead of counting twice.
      trackWorkEvent("job_operation_finished", {
        companyId: args.companyId,
        userId: args.userId,
        jobOperationId: args.jobOperationId,
        jobId
      });

      // The only way to observe the automatic completion. When this was the
      // last operation, sync_finish_job_operation has already flipped the job
      // to Completed inside the same transaction as the status write above —
      // in Postgres, with no application call site in any runtime. Reading the
      // row back here is what closes the last link of the benchmark chain
      // (created → released → started → reported → finished → completed).
      // Keyed on jobId, so it collapses with the manual complete route rather
      // than counting a second completion.
      const completed = await client
        .from("job")
        .select("status")
        .eq("id", jobId)
        .eq("companyId", args.companyId)
        .maybeSingle();

      if (completed.data?.status === "Completed") {
        trackWorkEvent("job_completed", {
          companyId: args.companyId,
          userId: args.userId,
          jobId,
          path: "auto"
        });
      }
    }
  }

  return result;
}

/**
 * Returns picked-but-unconsumed material a Done operation left at lineside —
 * the whole job's remainder when it completed the job. Logged, never thrown:
 * the status change has already happened.
 */
export async function returnPickedRemainders(
  client: SupabaseClient<Database>,
  args: {
    jobOperationId: string;
    userId: string;
    companyId: string;
  }
): Promise<void> {
  const { error } = await erpPosting(
    "post-picking",
    { client, companyId: args.companyId, userId: args.userId },
    {
      type: "returnOperationRemainders",
      ...args
    }
  );
  if (error) {
    log.error("picked-material return sweep failed", {
      error,
      jobOperationId: args.jobOperationId,
      companyId: args.companyId
    });
  }
}

export async function getActiveJobOperationsByEmployee(
  client: SupabaseClient<Database>,
  args: {
    employeeId: string;
    companyId: string;
  }
) {
  return client.rpc("get_active_job_operations_by_employee", {
    employee_id: args.employeeId,
    company_id: args.companyId
  });
}

export async function getActiveJobOperationsByLocation(
  client: SupabaseClient<Database>,
  locationId: string,
  workCenterIds: string[] = []
) {
  return client.rpc("get_active_job_operations_by_location", {
    location_id: locationId,
    work_center_ids: workCenterIds
  });
}

/**
 * The member operations of the given batches: quantities and the job number.
 */
export async function getJobOperationBatchMembers(
  client: SupabaseClient<Database>,
  batchIds: string[],
  companyId: string
) {
  return client
    .from("jobOperation")
    .select(
      "jobOperationBatchId, operationQuantity, targetQuantity, job(jobId)"
    )
    .in("jobOperationBatchId", batchIds)
    .eq("companyId", companyId);
}

export type JobProject = {
  projectId: string;
  projectElementId: string | null;
  // The element's readable id when the job is charged to one, else the
  // project's identifier
  projectReadableId: string;
  projectName: string;
};

/**
 * The charge number of each job that has one, keyed by job id — what the
 * schedule cards show beside the sales order. The ERP twin is
 * `getJobProjects` in `production.service.ts`.
 */
export async function getJobProjects(
  client: SupabaseClient<Database>,
  companyId: string,
  jobIds: string[]
): Promise<{
  data: Record<string, JobProject>;
  error: PostgrestError | null;
}> {
  if (jobIds.length === 0) return { data: {}, error: null };

  const result = await fetchAllByIds(jobIds, (batch) =>
    client
      .from("job")
      .select(
        "id, projectId, projectElementId, project:project!job_project_fkey(identifier, name), projectElement:projectElement!job_projectElement_fkey(readableId, name)"
      )
      .in("id", batch)
      .eq("companyId", companyId)
      .not("projectId", "is", null)
      .order("id")
  );

  if (result.error) return { data: {}, error: result.error };

  const data: Record<string, JobProject> = {};
  for (const job of result.data ?? []) {
    const readableId =
      job.projectElement?.readableId ?? job.project?.identifier;
    if (!job.projectId || !job.project || !readableId) continue;
    data[job.id] = {
      projectId: job.projectId,
      projectElementId: job.projectElementId,
      projectReadableId: readableId,
      projectName: job.projectElement?.name ?? job.project.name
    };
  }

  return { data, error: null };
}

/**
 * The shell's view of the operator's open time, from one read of their open
 * events: how many operations they are on, and whether their own Setup or
 * Labor time runs (what the idle check watches). Open events per operator are
 * few, so the counting happens here rather than in a second query.
 */
export async function getOpenEventSummary(
  client: SupabaseClient<Database>,
  args: { employeeId: string; companyId: string }
) {
  const open = await client
    .from("productionEvent")
    .select("jobOperationId, type")
    .eq("employeeId", args.employeeId)
    .eq("companyId", args.companyId)
    .is("endTime", null);
  if (open.error) return { data: null, error: open.error };
  return {
    data: {
      activeJobs: new Set(open.data.map((e) => e.jobOperationId)).size,
      ownTimerRunning: open.data.some((e) => e.type !== "Machine")
    },
    error: null
  };
}

export async function getCustomers(
  client: SupabaseClient<Database>,
  companyId: string,
  customerIds: string[]
) {
  return client
    .from("customer")
    .select("id, name")
    .in("id", customerIds)
    .eq("companyId", companyId);
}

export async function getFailureModesList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("maintenanceFailureMode")
    .select("id, name")
    .eq("companyId", companyId)
    .order("name");
}

export async function getQualityIssueTypesList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("nonConformanceType")
    .select("id, name")
    .eq("companyId", companyId)
    .order("name");
}

export async function getJobOperationProcedure(
  client: SupabaseClient<Database>,
  operationId: string
) {
  const [attributes, parameters] = await Promise.all([
    client
      .from("jobOperationStep")
      .select(
        "*, jobOperationStepRecord(*, jobOperationStepRecordFile(id, photoCaptureId, label, path, sortOrder)), jobOperationStepSlide(*)"
      )
      .eq("operationId", operationId),
    client
      .from("jobOperationParameter")
      .select("*")
      .eq("operationId", operationId)
  ]);

  return {
    attributes: attributes.data ?? [],
    parameters: parameters.data ?? []
  };
}

/**
 * Render/display metadata for 3D model slides: glbPath when the assembler service
 * has converted a STEP source (fast to load), modelPath as the raw fallback the
 * viewer parses client-side, thumbnailPath for the carousel.
 */
export async function getModelUploadsByIds(
  client: SupabaseClient<Database>,
  ids: string[]
) {
  return client
    .from("modelUpload")
    .select(
      "id, name, modelPath, thumbnailPath, glbPath, processingStatus, optimizedModelPath"
    )
    .in("id", ids);
}

/**
 * Step-aware 3D playback for the assembly view: when the operation is linked to a
 * (synced) assembly instruction whose model has converted artifacts, return the
 * GLB + graph paths and the instruction's animated steps. The view maps the
 * operator's current BOP step to its instruction step via the
 * assemblyInstructionStepId provenance marker and drives the AssemblyPlayer to it.
 * Null when there's no link or no converted artifacts (the static slides remain).
 */
export async function getAssemblyPlaybackByOperationId(
  client: SupabaseClient<Database>,
  operationId: string
) {
  const operation = await client
    .from("jobOperation")
    .select("assemblyInstructionId")
    .eq("id", operationId)
    .single();
  const instructionId = operation.data?.assemblyInstructionId;
  if (!instructionId) return null;

  const instruction = await client
    .from("assemblyInstruction")
    .select("id, modelUpload(glbPath, graphPath)")
    .eq("id", instructionId)
    .single();
  const model = instruction.data?.modelUpload as {
    glbPath: string | null;
    graphPath: string | null;
  } | null;
  if (!model?.glbPath || !model?.graphPath) return null;

  const steps = await client
    .from("assemblyInstructionStep")
    .select(
      "id, title, instructionText, componentNodeIds, hiddenComponentNodeIds, parentStepId, usedInStepId, isSubAssembly, motion, camera, orientation, fastener, durationSeconds, warnings"
    )
    .eq("assemblyInstructionId", instructionId)
    .order("sortOrder", { ascending: true });

  if (!steps.data || steps.data.length === 0) return null;
  return {
    glbPath: model.glbPath,
    graphPath: model.graphPath,
    steps: steps.data
  };
}

export async function getJobAttributesByOperationId(
  client: SupabaseClient<Database>,
  operationId: string
) {
  return client
    .from("jobOperationStep")
    .select(
      "*, jobOperationStepRecord(*, jobOperationStepRecordFile(id, photoCaptureId, label, path, sortOrder))"
    )
    .eq("operationId", operationId);
}

/**
 * Tenant check for a caller-supplied job operation id. Routes read operations
 * with a service-role client (operators often lack RLS rights), so this scoped
 * lookup is the boundary: null data means the id is not in the company.
 */
export async function getJobOperationForCompany(
  client: SupabaseClient<Database>,
  operationId: string,
  companyId: string
) {
  return client
    .from("jobOperation")
    .select(
      "id, jobId, jobMakeMethodId, jobOperationBatchId, operationType, jobMakeMethod(requiresSerialTracking)"
    )
    .eq("id", operationId)
    .eq("companyId", companyId)
    .maybeSingle();
}

export async function getJob(client: SupabaseClient<Database>, jobId: string) {
  return client
    .from("jobs")
    .select("*, customer(name)")
    .eq("id", jobId)
    .single();
}

const getItemFiles = async (
  client: SupabaseClient<Database>,
  companyId: string,
  items: Array<{ itemId: string }>
) => {
  const getFile = async (id: string) => {
    const res = await storage(client)
      .company(companyId)
      .list(`${companyId}/parts/${id}`);

    if (!res.data?.length) return null;

    return res.data.map((f): StorageItem => ({
      ...f,
      bucket: "parts",
      itemId: id
    }));
  };

  const elems = items.map((el) => getFile(el.itemId));

  const results = await Promise.all(elems);

  return results.filter((f) => f !== null).flat();
};

export async function getJobFiles(
  client: SupabaseClient<Database>,
  companyId: string,
  job: Job,
  items: Array<{ itemId: string }>
): Promise<StorageItem[]> {
  if (job.salesOrderLineId || job.quoteLineId) {
    const opportunityLine = job.salesOrderLineId || job.quoteLineId;

    const [opportunityLineFiles, jobFiles, itemFiles] = await Promise.all([
      storage(client)
        .company(companyId)
        .list(`${companyId}/opportunity-line/${opportunityLine}`),
      storage(client).company(companyId).list(`${companyId}/job/${job.id}`),
      getItemFiles(client, companyId, items)
    ]);

    // Combine and return both sets of files
    return [
      ...(opportunityLineFiles.data ?? []).map((f) => ({
        ...f,
        bucket: "opportunity-line"
      })),
      ...(jobFiles.data ?? []).map((f) => ({ ...f, bucket: "job" })),
      ...itemFiles
    ];
  } else {
    const [jobFiles, itemFiles] = await Promise.all([
      storage(client).company(companyId).list(`${companyId}/job/${job.id}`),
      getItemFiles(client, companyId, items)
    ]);

    return [
      ...(jobFiles.data ?? []).map((f) => ({ ...f, bucket: "job" })),
      ...itemFiles
    ];
  }
}

export async function getJobMakeMethod(
  client: SupabaseClient<Database>,
  id: string
) {
  return client.from("jobMakeMethod").select("*").eq("id", id).single();
}

export type MethodVersion = {
  version: number;
  status: Database["public"]["Enums"]["makeMethodStatus"] | null;
};

/**
 * The make method version a job method was copied from, with that version's
 * live status. The status is display-only, so a failed read is logged and the
 * version shown without it rather than failing the page.
 */
export async function getMethodVersion(
  client: SupabaseClient<Database>,
  jobMakeMethod: { itemId: string; version: number } | null | undefined,
  companyId: string
): Promise<MethodVersion | null> {
  if (!jobMakeMethod) return null;
  const version = Number(jobMakeMethod.version);
  const { data, error } = await client
    .from("makeMethod")
    .select("status")
    .eq("itemId", jobMakeMethod.itemId)
    .eq("version", jobMakeMethod.version)
    .eq("companyId", companyId)
    .maybeSingle();
  if (error) {
    log.warning("Could not read the make method version's status", {
      companyId,
      itemId: jobMakeMethod.itemId,
      version,
      error
    });
    return { version, status: null };
  }
  return { version, status: data?.status ?? null };
}

/**
 * Batch-wide material requirement per item: summed estimated vs issued across
 * every member operation's BOM lines. Feeds the batch-mode materials panel so
 * the operator sees the combined pick (e.g. 6,500 seeds); recording still
 * happens per member via the issue fn's trackedEntitiesToBatch case.
 */
export type BatchMaterialTotal = {
  required: number;
  issued: number;
  itemReadableId: string | null;
  name: string | null;
  thumbnailPath: string | null;
  itemType: string | null;
  // Where the members' rows say to pick it from (the first one set).
  storageUnitName: string | null;
  storageUnitEffectiveNettable: boolean | null;
  unitOfMeasureCode: string | null;
  requiresBatchTracking: boolean;
  requiresSerialTracking: boolean;
  // each member's share, in member order, for the per-job split line
  perMember: { jobOperationId: string; required: number }[];
};

/**
 * The batch's materials, summed per item across every member. Reads the same
 * op-linked rows the shared pick (issue `trackedEntitiesToBatch`) issues
 * against, so what the batch view shows is exactly what one pick can cover.
 */
export async function getBatchMaterialTotals(
  client: SupabaseClient<Database>,
  args: { batchId: string; companyId: string }
): Promise<Record<string, BatchMaterialTotal>> {
  const members = await client
    .from("jobOperation")
    .select("id, jobMakeMethodId")
    .eq("jobOperationBatchId", args.batchId)
    .eq("companyId", args.companyId);
  if (members.error || !members.data?.length) return {};
  // A member's materials are what its operation view lists — its make method's
  // BOM — with a row linked straight to a member operation kept on it. The
  // batch pick (`issue` trackedEntitiesToBatch) attributes rows the same way.
  const memberIds = new Set(members.data.map((m) => m.id));
  const memberByMakeMethod = new Map(
    members.data
      .filter((m) => m.jobMakeMethodId)
      .map((m) => [m.jobMakeMethodId as string, m.id])
  );
  const rows = await client
    .from("jobMaterial")
    .select(
      "itemId, jobOperationId, jobMakeMethodId, estimatedQuantity, quantityIssued, description, unitOfMeasureCode, requiresBatchTracking, requiresSerialTracking, item(readableIdWithRevision, thumbnailPath, type), storageUnit(name, effectiveNettable)"
    )
    .or(
      [
        `jobOperationId.in.(${[...memberIds].join(",")})`,
        memberByMakeMethod.size
          ? `jobMakeMethodId.in.(${[...memberByMakeMethod.keys()].join(",")})`
          : null
      ]
        .filter(Boolean)
        .join(",")
    )
    .eq("companyId", args.companyId);
  const totals: Record<string, BatchMaterialTotal> = {};
  for (const r of rows.data ?? []) {
    const jobOperationId =
      r.jobOperationId && memberIds.has(r.jobOperationId)
        ? r.jobOperationId
        : memberByMakeMethod.get(r.jobMakeMethodId);
    if (!r.itemId || !jobOperationId) continue;
    const t = (totals[r.itemId] ??= {
      required: 0,
      issued: 0,
      itemReadableId: r.item?.readableIdWithRevision ?? null,
      thumbnailPath: r.item?.thumbnailPath ?? null,
      itemType: r.item?.type ?? null,
      storageUnitName: null,
      storageUnitEffectiveNettable: null,
      name: r.description ?? null,
      unitOfMeasureCode: r.unitOfMeasureCode ?? null,
      requiresBatchTracking: Boolean(r.requiresBatchTracking),
      requiresSerialTracking: Boolean(r.requiresSerialTracking),
      perMember: []
    });
    if (!t.storageUnitName && r.storageUnit?.name) {
      t.storageUnitName = r.storageUnit.name;
      t.storageUnitEffectiveNettable = r.storageUnit.effectiveNettable;
    }
    const required = Number(r.estimatedQuantity ?? 0);
    t.required += required;
    t.issued += Number(r.quantityIssued ?? 0);
    const share = t.perMember.find((m) => m.jobOperationId === jobOperationId);
    if (share) share.required += required;
    else t.perMember.push({ jobOperationId, required });
  }
  // Rounded to internal scale like the pick's own check (splitPickAcrossMembers),
  // so a requirement finer than a quantity input (0.000072 KG) reads as done
  // once the pickable 0.00007 is issued, and the default pick is one it accepts.
  for (const t of Object.values(totals)) {
    t.required = round(t.required);
    t.issued = round(t.issued);
  }
  return totals;
}

export type BatchStep = {
  key: string;
  name: string;
  type: string;
  sortOrder: number;
  required: boolean;
  unitOfMeasureCode: string | null;
  minValue: number | null;
  maxValue: number | null;
  listValues: string[] | null;
  // Read with `parsePhotoCaptures`.
  photoCaptures: Json | null;
  // The reference material, taken from the first member carrying the step
  // (the same procedure step on every job).
  description: Json | null;
  slides: {
    id: string;
    imagePath: string | null;
    caption: string | null;
    sortOrder: number | null;
    annotations: Json | null;
  }[];
  // One entry per member operation carrying this step.
  perMember: {
    jobOperationId: string;
    stepId: string;
    recorded: boolean;
    record: BatchStepRecord | null;
  }[];
};

export type BatchStepRecord = {
  value: string | null;
  numericValue: number | null;
  booleanValue: boolean | null;
  userValue: string | null;
};

export type BatchParameter = {
  key: string;
  // Distinct values and the member operations holding each; one entry when
  // every job runs the same setting.
  values: { value: string; jobOperationIds: string[] }[];
};

export type BatchWorkInstructions = Awaited<
  ReturnType<typeof getBatchWorkInstructions>
>;

export type BatchFile = StorageItem & {
  storagePath: string;
  // The member job a job file belongs to; null for item files every job shares.
  jobReadableId: string | null;
};

/**
 * The batch view's work instructions, aggregated across members: each step
 * once (members share the routing) with who has recorded it, each parameter
 * once with any per-job differences, and every file — the item's shared
 * drawings once, plus each job's own attachments labelled by job.
 */
export async function getBatchWorkInstructions(
  client: SupabaseClient<Database>,
  args: { batchId: string; companyId: string }
): Promise<{
  steps: BatchStep[];
  parameters: BatchParameter[];
  files: BatchFile[];
}> {
  const members = await client
    .from("jobOperation")
    .select("id, jobId, job(jobId, itemId), jobMakeMethod(itemId)")
    .eq("jobOperationBatchId", args.batchId)
    .eq("companyId", args.companyId);
  if (members.error || !members.data?.length) {
    return { steps: [], parameters: [], files: [] };
  }
  const memberIds = members.data.map((m) => m.id);

  const [steps, parameters] = await Promise.all([
    client
      .from("jobOperationStep")
      .select(
        "id, operationId, name, type, sortOrder, required, unitOfMeasureCode, minValue, maxValue, listValues, photoCaptures, description, jobOperationStepSlide(id, imagePath, caption, sortOrder, annotations), jobOperationStepRecord(index, value, numericValue, booleanValue, userValue)"
      )
      .in("operationId", memberIds)
      .eq("companyId", args.companyId),
    client
      .from("jobOperationParameter")
      .select("operationId, key, value")
      .in("operationId", memberIds)
      .eq("companyId", args.companyId)
  ]);

  const stepsByKey = new Map<string, BatchStep>();
  for (const step of steps.data ?? []) {
    const key = `${step.sortOrder ?? 0}|${step.type}|${step.name}`;
    const entry =
      stepsByKey.get(key) ??
      ({
        key,
        name: step.name,
        type: step.type,
        sortOrder: Number(step.sortOrder ?? 0),
        required: Boolean(step.required),
        unitOfMeasureCode: step.unitOfMeasureCode ?? null,
        minValue: step.minValue ?? null,
        maxValue: step.maxValue ?? null,
        listValues: step.listValues ?? null,
        photoCaptures: step.photoCaptures ?? null,
        description: step.description ?? null,
        slides: step.jobOperationStepSlide ?? [],
        perMember: []
      } satisfies BatchStep);
    const records = step.jobOperationStepRecord ?? [];
    const record = records.find((r) => r.index === 0) ?? records[0] ?? null;
    entry.perMember.push({
      jobOperationId: step.operationId,
      stepId: step.id,
      recorded: records.length > 0,
      record: record
        ? {
            value: record.value ?? null,
            numericValue: record.numericValue ?? null,
            booleanValue: record.booleanValue ?? null,
            userValue: record.userValue ?? null
          }
        : null
    });
    stepsByKey.set(key, entry);
  }

  const parametersByKey = new Map<string, BatchParameter>();
  for (const parameter of parameters.data ?? []) {
    const entry = parametersByKey.get(parameter.key) ?? {
      key: parameter.key,
      values: []
    };
    const same = entry.values.find((v) => v.value === parameter.value);
    if (same) same.jobOperationIds.push(parameter.operationId);
    else
      entry.values.push({
        value: parameter.value,
        jobOperationIds: [parameter.operationId]
      });
    parametersByKey.set(parameter.key, entry);
  }

  // Storage has no multi-folder list: one listing per member job and per
  // distinct item, bounded by the batch's size (the same shape getJobFiles uses).
  const jobs = members.data
    .map((m) => ({
      id: m.jobId,
      readableId: (m.job as { jobId?: string } | null)?.jobId ?? m.jobId
    }))
    .filter((job, i, all) => all.findIndex((j) => j.id === job.id) === i);
  // The item an operation builds is its make method's — a sub-assembly's,
  // not the job's top-level part — as get_job_operation_by_id resolves it.
  const itemIds = [
    ...new Set(
      members.data
        .map(
          (m) =>
            (m.jobMakeMethod as { itemId?: string } | null)?.itemId ??
            (m.job as { itemId?: string } | null)?.itemId
        )
        .filter((id): id is string => !!id)
    )
  ];
  const [jobFiles, itemFiles] = await Promise.all([
    Promise.all(
      jobs.map(async (job) => {
        const folder = `${args.companyId}/job/${job.id}`;
        const listed = await storage(client)
          .company(args.companyId)
          .list(folder);
        return (listed.data ?? []).map((file): BatchFile => ({
          ...file,
          bucket: "job",
          storagePath: `${folder}/${file.name}`,
          jobReadableId: job.readableId
        }));
      })
    ),
    Promise.all(
      itemIds.map(async (itemId) => {
        const folder = `${args.companyId}/parts/${itemId}`;
        const listed = await storage(client)
          .company(args.companyId)
          .list(folder);
        return (listed.data ?? []).map((file): BatchFile => ({
          ...file,
          bucket: "parts",
          itemId,
          storagePath: `${folder}/${file.name}`,
          jobReadableId: null
        }));
      })
    )
  ]);

  return {
    steps: [...stepsByKey.values()].sort((a, b) => a.sortOrder - b.sortOrder),
    parameters: [...parametersByKey.values()],
    files: [
      ...itemFiles.flat(),
      ...jobFiles.flat().sort((a, b) =>
        (a.jobReadableId ?? "").localeCompare(
          b.jobReadableId ?? "",
          undefined,
          {
            numeric: true
          }
        )
      )
    ].filter(
      // Supabase lists a folder placeholder with no id; it is not a file.
      (file) => file.id && !file.name.startsWith(".")
    )
  };
}

/**
 * A kit part used at the operation's steps, though the kit is issued on its
 * own line: shown where it is used, never issued or counted again here.
 */
export type KitPartUsedHere = {
  itemId: string;
  /** Per kit at this operation's steps, times the kit line's planned kits. */
  quantity: number;
  jobOperationStepIds: string[];
  via: {
    kitMaterialId: string;
    kitReadableId: string;
    kitOperationId: string | null;
    kitOperationOrder?: number;
  };
};

/** One row per kit line and part, its uses on the operation's steps summed. */
function kitPartsUsedAt(
  uses: {
    itemId: string;
    quantity: number;
    jobOperationStepId: string;
    kit: {
      id: string;
      estimatedQuantity: number | null;
      jobOperationId: string | null;
      item: { readableIdWithRevision: string | null } | null;
      jobOperation: { order: number } | null;
    } | null;
  }[]
): KitPartUsedHere[] {
  const byKitPart = new Map<string, KitPartUsedHere>();
  for (const use of uses) {
    const kit = use.kit;
    if (!kit) continue;
    const key = `${kit.id}:${use.itemId}`;
    const kits = Number(kit.estimatedQuantity ?? 0);
    const row = byKitPart.get(key);
    if (row) {
      row.quantity += Number(use.quantity) * kits;
      row.jobOperationStepIds.push(use.jobOperationStepId);
      continue;
    }
    byKitPart.set(key, {
      itemId: use.itemId,
      quantity: Number(use.quantity) * kits,
      jobOperationStepIds: [use.jobOperationStepId],
      via: {
        kitMaterialId: kit.id,
        kitReadableId: kit.item?.readableIdWithRevision ?? "",
        kitOperationId: kit.jobOperationId,
        kitOperationOrder: kit.jobOperation?.order
      }
    });
  }
  return [...byKitPart.values()];
}

export async function getJobMaterialsByOperationId(
  client: SupabaseClient<Database>,
  args: {
    operation: BaseOperationWithDetails;
    trackedEntityId: string | undefined;
    requiresSerialTracking: boolean;
    // Batch parents share ONE lot entity across every unit, so consumed inputs
    // can't be attributed per-unit by the parent entity alone. When the operator
    // scanned from the assembly view we stamped the 1-based unit onto the Consume
    // activity ("Unit" attribute); pass the 0-based unit being viewed so we can
    // attribute issued quantities to it. Defaults keep the operation view unchanged.
    requiresBatchTracking?: boolean;
    unitIndex?: number;
  }
) {
  const {
    operation,
    trackedEntityId,
    requiresSerialTracking,
    requiresBatchTracking = false,
    unitIndex = 0
  } = args;

  const [materials, trackedInputs, uses] = await Promise.all([
    client
      .from("jobMaterialWithMakeMethodId")
      .select("*, storageUnit(effectiveNettable)")
      .eq("jobMakeMethodId", operation.jobMakeMethodId)
      .order("itemReadableId", { ascending: true })
      .order("id", { ascending: true }),
    getTrackedInputs(client, trackedEntityId),
    // Kit parts used at this operation's steps, wherever the kit is issued.
    client
      .from("jobMaterialUse")
      .select(
        "id, itemId, quantity, jobOperationStepId, jobOperationStep!inner(operationId), kit:jobMaterial!jobMaterialUse_kitMaterialId_fkey(id, estimatedQuantity, jobOperationId, item(readableIdWithRevision), jobOperation(order))"
      )
      .eq("jobOperationStep.operationId", operation.id)
  ]);
  if (uses.error) {
    // A display aid: the kit line still issues its parts.
    log.error("Failed to read the kit parts used at an operation", {
      operationId: operation.id,
      error: uses.error
    });
  }
  const kitPartsUsedHere = kitPartsUsedAt(uses.data ?? []);

  const kittedMakeMethodIds = new Set(
    materials.data?.flatMap((m) =>
      m.kit && m.jobMaterialMakeMethodId ? [m.jobMaterialMakeMethodId] : []
    ) ?? []
  );
  if (kittedMakeMethodIds.size) {
    const kittedMaterials = await client
      .from("jobMaterialWithMakeMethodId")
      .select("*, storageUnit(effectiveNettable)")
      .in("jobMakeMethodId", Array.from(kittedMakeMethodIds))
      .neq("methodType", "Make to Order");

    // Create a map of parent kit materials by their make method ID
    const kitParentMap = new Map();
    materials.data?.forEach((material) => {
      if (material.kit && material.jobMaterialMakeMethodId) {
        kitParentMap.set(material.jobMaterialMakeMethodId, material);
      }
    });

    // Add parent reference to each kitted material
    const processedKittedMaterials = (kittedMaterials.data ?? []).map(
      (material) => ({
        ...material,
        isKitComponent: true,
        kitParentId: Array.from(kitParentMap.entries()).find(
          ([makeMethodId]) => makeMethodId === material.jobMakeMethodId
        )?.[1]?.id
      })
    );

    materials.data = [...(materials.data ?? []), ...processedKittedMaterials];
  }

  const inventoryItemIds = [
    ...new Set(
      (materials.data ?? [])
        .filter((material) => material.methodType === "Pull from Inventory")
        .map((material) => material.itemId)
        .filter((itemId): itemId is string => !!itemId)
    )
  ];
  const companyId = materials.data?.[0]?.companyId;
  const live =
    inventoryItemIds.length > 0 && companyId
      ? await client.rpc("get_job_issue_bins", {
          p_company_id: companyId,
          p_job_id: operation.jobId,
          p_item_ids: inventoryItemIds
        })
      : null;
  if (live?.error) {
    // The bins are a display aid: without them a material shows the bin it
    // names, so a failed read does not fail the operation page.
    log.error("Failed to read the issue bins of a job", {
      jobId: operation.jobId,
      error: live.error
    });
  } else if (live && materials.data) {
    const binsByItem = new Map<string, LiveStorageUnit[]>();
    for (const bin of live.data) {
      const bins = binsByItem.get(bin.itemId) ?? [];
      bins.push({
        id: bin.storageUnitId,
        name: bin.storageUnitName,
        quantity: bin.quantity
      });
      binsByItem.set(bin.itemId, bins);
    }
    const availableByItem = new Map(
      [...binsByItem].map(([itemId, bins]) => [
        itemId,
        bins.reduce((total, bin) => total + bin.quantity, 0)
      ])
    );
    // Before quantityIssued is narrowed to one unit below: a shortage is
    // job-wide.
    const shortages = materialStockShortages(materials.data, availableByItem);
    materials.data = materials.data.map((material) => ({
      ...material,
      liveStorageUnits: material.itemId
        ? (binsByItem.get(material.itemId) ?? [])
        : [],
      stockShortage: (material.id && shortages.get(material.id)) || null
    }));
  }

  // Step assignment (Phase 2: part ↔ step, many-to-many). The make-method view doesn't carry
  // the join rows, so look them up from jobMaterialStep and attach an array. No rows = the
  // material applies to the whole operation (shown on every step); 1+ rows scope it to those
  // steps so the MES shows only the parts involved in the current step. Each link may carry
  // a per-step quantity (NULL = the full BOM line quantity), so a line split across steps
  // shows the split share on each step. The quantity column ships with this branch's
  // migration (main-only), so fall back to the bare links against a pre-migration schema.
  let stepLinks = await client
    .from("jobMaterialStep")
    .select("jobMaterialId, jobOperationStepId, quantity")
    .in(
      "jobMaterialId",
      (materials.data ?? []).map((m) => m.id ?? "")
    );
  if (isMissingQuantityColumn(stepLinks.error)) {
    stepLinks = (await client
      .from("jobMaterialStep")
      .select("jobMaterialId, jobOperationStepId")
      .in(
        "jobMaterialId",
        (materials.data ?? []).map((m) => m.id ?? "")
      )) as unknown as typeof stepLinks;
  }
  const stepIdsByMaterialId = new Map<string, string[]>();
  const stepQuantitiesByMaterialId = new Map<
    string,
    Record<string, number | null>
  >();
  for (const r of stepLinks.data ?? []) {
    const list = stepIdsByMaterialId.get(r.jobMaterialId) ?? [];
    list.push(r.jobOperationStepId);
    stepIdsByMaterialId.set(r.jobMaterialId, list);
    const quantities = stepQuantitiesByMaterialId.get(r.jobMaterialId) ?? {};
    quantities[r.jobOperationStepId] = r.quantity;
    stepQuantitiesByMaterialId.set(r.jobMaterialId, quantities);
  }
  // Scrapped parts whose replacement the water spider has not brought yet:
  // the scrap filed the request, and resolving it clears the marker.
  const awaitingReplacement = await client
    .from("jobMaterialScrap")
    .select("jobMaterialId, quantity, materialRequest!inner(status)")
    .in(
      "jobMaterialId",
      (materials.data ?? []).map((m) => m.id ?? "")
    )
    .eq("materialRequest.status", "Open");
  if (awaitingReplacement.error) {
    // A display aid: without it the row shows no marker, and the request is
    // still on the water spider's list.
    log.error("Failed to read the replacements a job is waiting for", {
      jobId: operation.jobId,
      error: awaitingReplacement.error
    });
  }
  const replacementByMaterialId = new Map<string, number>();
  for (const scrap of awaitingReplacement.data ?? []) {
    replacementByMaterialId.set(
      scrap.jobMaterialId,
      (replacementByMaterialId.get(scrap.jobMaterialId) ?? 0) + scrap.quantity
    );
  }
  if (materials.data) {
    materials.data = materials.data.map((m) => ({
      ...m,
      jobOperationStepIds: stepIdsByMaterialId.get(m.id ?? "") ?? [],
      jobOperationStepQuantities:
        stepQuantitiesByMaterialId.get(m.id ?? "") ?? {},
      replacementRequested: replacementByMaterialId.get(m.id ?? "") ?? 0
    }));
  }

  // The descendant rpc doesn't return expirationDate, so look it up from
  // trackedEntity for the consumed inputs in one batched call. This lets
  // us flag materials whose CONSUMED stock is now past expiry — useful
  // when the user manually overrides a batch's expirationDate after
  // consumption (food-safety scenario: rice flour shouldn't outlive its
  // already-stale rice).
  const consumedEntityIds = Array.from(
    new Set((trackedInputs.data ?? []).map((i) => i.id).filter(Boolean))
  );
  let expiredConsumed: { data: { id: string }[] | null } = {
    data: [] as { id: string }[]
  };
  if (consumedEntityIds.length > 0) {
    const job = await client
      .from("job")
      .select("companyId")
      .eq("id", operation.jobId)
      .single();
    // A missing job row must not silently degrade the expiry cutoff to UTC
    // (getCompanyTimeZone("") resolves no company and falls back).
    if (job.error || !job.data) {
      throw new Error(
        `Failed to resolve job ${operation.jobId} for the expiry check: ${
          job.error?.message ?? "not found"
        }`
      );
    }
    const todayStr = datetime
      .today(await getCompanyTimeZone(client, job.data.companyId))
      .toString();
    expiredConsumed = await client
      .from("trackedEntity")
      .select("id")
      .in("id", consumedEntityIds)
      .not("expirationDate", "is", null)
      .lt("expirationDate", todayStr);
  }
  const expiredConsumedIds = new Set(
    (expiredConsumed.data ?? []).map((r) => r.id)
  );
  const consumedExpiredFor = (materialId: string | null) =>
    (trackedInputs.data ?? []).some(
      (input) =>
        (input.activityAttributes as TrackedActivityAttributes)?.[
          "Job Material"
        ] === materialId && expiredConsumedIds.has(input.id)
    );

  // How much of each material has already been picked (staged at lineside) across any
  // non-cancelled picking-list line. Picking is optional, so this is additive overlay
  // data — materials with no picking activity have no entry and render unchanged.
  const materialIds = Array.from(
    new Set(
      (materials.data ?? []).map((m) => m.id).filter((id): id is string => !!id)
    )
  );
  const pickedByMaterial = await getPickedQuantitiesByJobMaterial(
    client,
    materialIds
  );
  const pickedFor = (materialId: string | null) =>
    (materialId ? pickedByMaterial[materialId] : undefined) ?? {
      quantityPicked: 0,
      quantityToPick: 0,
      pickedByItem: []
    };

  if (requiresSerialTracking) {
    return {
      materials:
        materials.data?.map((material) => {
          const hasExpiredConsumed = consumedExpiredFor(material.id);
          const picked = pickedFor(material.id);
          if (
            !material.requiresSerialTracking &&
            !material.requiresBatchTracking
          )
            return { ...material, hasExpiredConsumed, ...picked };
          const issuedForTrackedParent =
            trackedInputs.data
              ?.filter(
                (input) =>
                  (input.activityAttributes as TrackedActivityAttributes)?.[
                    "Job Material"
                  ] === material.id
              )
              .reduce((acc, input) => {
                return acc + input.quantity;
              }, 0) ?? 0;

          return {
            ...material,
            quantityIssued: issuedForTrackedParent,
            hasExpiredConsumed,
            ...picked
          };
        }) ?? [],
      trackedInputs: trackedInputs.data ?? [],
      kitPartsUsedHere
    };
  } else if (requiresBatchTracking) {
    // Batch parent: every unit shares one lot entity, so trackedInputs are ALL the
    // serials/batches consumed into that lot across every unit. Attribute the current
    // unit's issued quantity from the "Unit" attribute we stamp at issue time (1-based).
    // Consumes made before that stamp existed carry no "Unit" — fall back to the
    // job-wide-minus-earlier-units heuristic for those only. The returned quantityIssued
    // is per-unit (the component renders it directly, no clamp).
    const currentUnitNumber = unitIndex + 1;
    return {
      materials:
        materials.data?.map((material) => {
          const hasExpiredConsumed = consumedExpiredFor(material.id);
          const picked = pickedFor(material.id);
          if (
            !material.requiresSerialTracking &&
            !material.requiresBatchTracking
          )
            return { ...material, hasExpiredConsumed, ...picked };

          const forMaterial = (trackedInputs.data ?? []).filter(
            (input) =>
              (input.activityAttributes as TrackedActivityAttributes)?.[
                "Job Material"
              ] === material.id
          );
          const unitAttr = (input: (typeof forMaterial)[number]) =>
            (input.activityAttributes as TrackedActivityAttributes)?.Unit;

          const issuedThisUnit = forMaterial
            .filter((input) => Number(unitAttr(input)) === currentUnitNumber)
            .reduce((acc, input) => acc + input.quantity, 0);

          // Legacy (unstamped) consumes → distribute with the old per-unit heuristic.
          const legacyTotal = forMaterial
            .filter((input) => unitAttr(input) == null)
            .reduce((acc, input) => acc + input.quantity, 0);
          const requiredPerUnit =
            material.quantity ?? material.estimatedQuantity ?? 0;
          const legacyShare = Math.min(
            requiredPerUnit,
            Math.max(0, legacyTotal - unitIndex * requiredPerUnit)
          );

          return {
            ...material,
            quantityIssued: issuedThisUnit + legacyShare,
            hasExpiredConsumed,
            ...picked
          };
        }) ?? [],
      trackedInputs: trackedInputs.data ?? [],
      kitPartsUsedHere
    };
  } else {
    return {
      materials: (materials.data ?? []).map((material) => ({
        ...material,
        hasExpiredConsumed: consumedExpiredFor(material.id),
        ...pickedFor(material.id)
      })),
      trackedInputs: trackedInputs.data ?? [],
      kitPartsUsedHere
    };
  }
}

/**
 * Backflush untracked materials when a job operation STEP is recorded. Units are
 * built one at a time; an untracked (not serial/batch) part is consumed as the
 * step that "owns" it is recorded, so recording that step issues one unit's worth
 * automatically instead of making the operator issue it by hand (tracked parts
 * still require a scan). `planStepBackflush` decides which step owns a part and
 * how much to issue. Eligibility mirrors backflush_job_materials (Material/Part/Consumable,
 * not Make to Order, untracked). Issue failures (e.g. insufficient stock) are
 * collected, not thrown — the part simply stays unissued and manually issuable.
 */
export async function backflushUntrackedMaterialsOnStepRecord(
  client: SupabaseClient<Database>,
  args: { jobOperationStepId: string; companyId: string; userId: string }
) {
  const step = await client
    .from("jobOperationStep")
    .select("id, operationId")
    .eq("id", args.jobOperationStepId)
    .eq("companyId", args.companyId)
    .single();
  if (step.error || !step.data.operationId) return { error: step.error };
  const operationId = step.data.operationId;

  const [steps, operation] = await Promise.all([
    client
      .from("jobOperationStep")
      .select("id")
      .eq("operationId", operationId)
      .order("sortOrder", { ascending: true })
      .order("id", { ascending: true }),
    client
      .from("jobOperation")
      .select("id, jobMakeMethodId")
      .eq("id", operationId)
      .single()
  ]);
  const firstStepId = steps.data?.[0]?.id;
  if (steps.error || !firstStepId) return { error: steps.error };
  if (operation.error || !operation.data?.jobMakeMethodId) {
    return { error: operation.error };
  }
  const stepIds = steps.data.map((s) => s.id);

  const materials = await client
    .from("jobMaterial")
    .select("id, itemId, quantity, quantityIssued, methodType, jobOperationId")
    .eq("jobMakeMethodId", operation.data.jobMakeMethodId)
    .eq("companyId", args.companyId)
    .in("itemType", ["Material", "Part", "Consumable"])
    .neq("methodType", "Make to Order")
    .eq("requiresSerialTracking", false)
    .eq("requiresBatchTracking", false);
  if (materials.error || !materials.data?.length) {
    return { error: materials.error };
  }

  // Falls back to the bare links against a pre-migration schema.
  let stepLinks = await client
    .from("jobMaterialStep")
    .select("jobMaterialId, jobOperationStepId, quantity")
    .in(
      "jobMaterialId",
      materials.data.map((m) => m.id)
    );
  if (isMissingQuantityColumn(stepLinks.error)) {
    stepLinks = (await client
      .from("jobMaterialStep")
      .select("jobMaterialId, jobOperationStepId")
      .in(
        "jobMaterialId",
        materials.data.map((m) => m.id)
      )) as unknown as typeof stepLinks;
  }
  if (stepLinks.error) return { error: stepLinks.error };

  const records = await client
    .from("jobOperationStepRecord")
    .select("jobOperationStepId, index")
    .in("jobOperationStepId", stepIds);
  if (records.error) return { error: records.error };

  const issues = planStepBackflush({
    operationId,
    stepIds,
    materials: materials.data,
    stepLinks: (stepLinks.data ?? []).map((link) => ({
      jobMaterialId: link.jobMaterialId,
      jobOperationStepId: link.jobOperationStepId,
      quantity: link.quantity ?? null
    })),
    records: records.data ?? []
  });

  const issuedById = new Map(
    materials.data.map((m) => [m.id, m.quantityIssued ?? 0])
  );
  const failures: string[] = [];
  for (const issue of issues) {
    const issued = await erpPosting(
      "issue",
      { client, companyId: args.companyId, userId: args.userId },
      {
        id: operationId,
        type: "partToOperation",
        itemId: issue.itemId,
        materialId: issue.materialId,
        quantity: issue.quantity,
        adjustmentType: "Negative Adjmt.",
        // quantityIssued was read with no lock: the ERP issues only what
        // still reaches the step's target under the material's lock.
        maxQuantityIssued:
          (issuedById.get(issue.materialId) ?? 0) + issue.quantity
      }
    );
    if (issued.error) failures.push(issued.error.message || issue.itemId);
  }

  return {
    error: failures.length
      ? new Error(
          `Backflush failed for ${failures.length} material(s): ${failures.join("; ")}`
        )
      : null
  };
}

export async function getJobOperationsAssignedToEmployee(
  client: SupabaseClient<Database>,
  employeeId: string,
  companyId: string
) {
  return client.rpc("get_assigned_job_operations", {
    user_id: employeeId,
    company_id: companyId
  });
}

export async function getJobOperationById(
  client: SupabaseClient<Database>,
  operationId: string
) {
  return client.rpc("get_job_operation_by_id", {
    operation_id: operationId
  });
}

export async function getJobOperationsByWorkCenter(
  client: SupabaseClient<Database>,
  { locationId, workCenterId }: { locationId: string; workCenterId: string }
) {
  return client.rpc("get_job_operations_by_work_center", {
    location_id: locationId,
    work_center_id: workCenterId
  });
}

export async function getJobParametersByOperationId(
  client: SupabaseClient<Database>,
  operationId: string
) {
  return client
    .from("jobOperationParameter")
    .select("*")
    .eq("operationId", operationId);
}

export async function getKanbanByJobId(
  client: SupabaseClient<Database>,
  jobId: string | null
) {
  if (!jobId) return { data: null, error: null };
  return client.from("kanban").select("*").eq("jobId", jobId).maybeSingle();
}

export async function getLocationsByCompany(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("location")
    .select("*")
    .eq("companyId", companyId)
    .order("name", { ascending: true });
}

export async function getNonConformanceActions(
  client: SupabaseClient<Database>,
  args: {
    itemId: string;
    processId: string;
    companyId: string;
  }
) {
  const result = await client.rpc("get_action_tasks_by_item_and_process", {
    p_item_id: args.itemId,
    p_process_id: args.processId,
    p_company_id: args.companyId
  });

  return (result.data ?? []) as {
    id: string;
    actionTypeName: string;
    assignee: string;
    nonConformanceId: string;
    notes: JSONContent;
  }[];
}

export async function getProcessesList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("process")
    .select(`id, name`)
    .eq("companyId", companyId)
    .order("name");
}

export async function getProductionEventsForJobOperation(
  client: SupabaseClient<Database>,
  args: {
    operationId: string;
    userId: string;
  }
) {
  return client
    .from("productionEvent")
    .select("*")
    .eq("jobOperationId", args.operationId);
}

export async function getProductionQuantitiesForJobOperation(
  client: SupabaseClient<Database>,
  operationId: string
) {
  return client
    .from("productionQuantity")
    .select("*")
    .eq("jobOperationId", operationId);
}

/**
 * Every productionEvent tagged with the batch — a batch timer started from any
 * member's operation page is tagged with the batch id, not one member's
 * operationId, so a batched operation view reads the batch's events rather than
 * its own to show the shared running timer and progress.
 */
export async function getProductionEventsForBatch(
  client: SupabaseClient<Database>,
  batchId: string
) {
  return client
    .from("productionEvent")
    .select("*")
    .eq("jobOperationBatchId", batchId);
}

export async function getToolsByOperationId(
  client: SupabaseClient<Database>,
  operationId: string
) {
  type Tool = {
    quantity: number;
    jobOperationStepIds: string[];
    item: {
      id: string;
      name: string;
      type: string;
      readableId: string | null;
    } | null;
  };

  // Read the job's OWN tools (jobOperationTool), not the method template. This carries the
  // tool ↔ step links (Phase 2, many-to-many) via jobOperationToolStep, copied from the
  // method by get-method, so the assembly view can show only the tools relevant to the
  // current step. No links = the tool applies to the whole operation (shown on every step).
  // Mirrors the per-step material filter.
  const result = await client
    .from("jobOperationTool")
    .select(
      "quantity, item:toolId(id, name, type, readableId), jobOperationToolStep(jobOperationStepId)"
    )
    .eq("operationId", operationId);

  const tools = (result.data ?? []).map((t) => ({
    quantity: (t as { quantity: number }).quantity,
    item: (t as { item: Tool["item"] }).item,
    jobOperationStepIds: (
      (t as { jobOperationToolStep?: { jobOperationStepId: string }[] })
        .jobOperationToolStep ?? []
    ).map((s) => s.jobOperationStepId)
  })) as Tool[];

  // Merge duplicate rows for the same tool (union step links, max quantity).
  // Older get-method copies inserted assembly-instruction tools AND method
  // tools separately, leaving e.g. one step-linked row plus one unlinked row —
  // which the MES would show on every step AND twice on the linked step.
  const merged = new Map<string, Tool>();
  for (const tool of tools) {
    const key = tool.item?.id;
    if (!key) {
      merged.set(`__no_item_${merged.size}`, tool);
      continue;
    }
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, tool);
    } else {
      existing.quantity = Math.max(existing.quantity, tool.quantity);
      existing.jobOperationStepIds = [
        ...new Set([
          ...existing.jobOperationStepIds,
          ...tool.jobOperationStepIds
        ])
      ];
    }
  }

  return {
    data: [...merged.values()],
    error: result.error
  };
}

export async function getNcrsByJobOperationId(
  client: SupabaseClient<Database>,
  jobOperationId: string
) {
  return client
    .from("nonConformanceJobOperation")
    .select(
      "nonConformanceId, nonConformance(id, nonConformanceId, status, priority)"
    )
    .eq("jobOperationId", jobOperationId);
}

export async function getRecentJobOperationsByEmployee(
  client: SupabaseClient<Database>,
  args: {
    employeeId: string;
    companyId: string;
  }
) {
  return client.rpc("get_recent_job_operations_by_employee", {
    employee_id: args.employeeId,
    company_id: args.companyId
  });
}

export async function getScrapReasonsList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("scrapReason")
    .select("id, name")
    .eq("companyId", companyId)
    .order("name");
}

/**
 * The tracked entities of a make method in UNIT-AXIS order — position `i` here is
 * the `index` every `jobOperationStepRecord` (and inspection result) for unit `i`
 * is stored under (`deriveUnits` in `~/utils/units`). So this order is not
 * cosmetic: it is the join key between a recorded value and the serial it was
 * recorded for, and it must be the same on every read, forever.
 *
 * `createdAt` alone is NOT that. `assign-serial-numbers` used to mint every
 * serial after the first in one INSERT, so they share a `createdAt`; Postgres
 * returns tied rows in physical order, and any UPDATE moves a row to the end of
 * it. Logging one serial complete therefore reshuffled the others, and the
 * values recorded at position 2 displayed under whichever serial slid into
 * position 2 — and the Assembly view then auto-completed that unit.
 *
 * The tiebreakers make the order a pure function of immutable columns:
 * `readableId` puts tied serials back in the sequence they were minted in
 * (serials are zero-padded, so text order is number order within a batch) and
 * `id` settles anything left. New serials no longer tie at all — the mint now
 * spaces their `createdAt` — so this only decides rows minted before that.
 *
 * ponytail: text order, so a batch whose counter overflowed its pad width
 * (…99 → …100 at size 2) sorts wrong among PRE-EXISTING tied rows. Sort with a
 * numeric collator in JS if that ever turns up.
 *
 * Kept in step with the ERP copy (`inventory.service.ts`), the inline copies
 * (`getJobOperationBatch` here, `JobHeader.tsx`) and the `issue` edge
 * function's serial-complete branch — they all index into this same axis.
 */
export async function getTrackedEntitiesByMakeMethodId(
  client: SupabaseClient<Database>,
  jobMakeMethodId: string,
  companyId: string
) {
  return client
    .from("trackedEntity")
    .select("*")
    .eq("attributes->>Job Make Method", jobMakeMethodId)
    .eq("companyId", companyId)
    .order("createdAt", { ascending: true })
    .order("readableId", { ascending: true })
    .order("id", { ascending: true });
}

/**
 * Were these units consumed into `parentTrackedEntityId`? Each unit's newest
 * Consume activity must output that parent. One read.
 */
export async function childrenConsumedInto(
  client: SupabaseClient<Database>,
  args: { companyId: string; parentTrackedEntityId: string; childIds: string[] }
): Promise<{ data: boolean; error: PostgrestError | null }> {
  const childIds = [...new Set(args.childIds)];
  if (childIds.length === 0) return { data: false, error: null };
  const read = await client
    .from("trackedActivityInput")
    .select(
      "trackedEntityId, trackedActivity!inner(type, createdAt, trackedActivityOutput(trackedEntityId))"
    )
    .in("trackedEntityId", childIds)
    .eq("companyId", args.companyId)
    .eq("trackedActivity.type", "Consume");
  if (read.error) return { data: false, error: read.error };

  const newest = new Map<
    string,
    { createdAt: string; outputs: (string | null)[] }
  >();
  for (const row of read.data ?? []) {
    const activity = row.trackedActivity;
    if (!activity || activity.type !== "Consume") continue;
    const seen = newest.get(row.trackedEntityId);
    if (seen && seen.createdAt >= activity.createdAt) continue;
    newest.set(row.trackedEntityId, {
      createdAt: activity.createdAt,
      outputs: (activity.trackedActivityOutput ?? []).map(
        (output) => output.trackedEntityId
      )
    });
  }
  return {
    data: childIds.every((id) =>
      newest.get(id)?.outputs.includes(args.parentTrackedEntityId)
    ),
    error: null
  };
}

/**
 * The name of the correction a rework operation belongs to, or null for a
 * plain rework (or an operation that is not a rework).
 */
export async function getReworkCorrectionName(
  client: SupabaseClient<Database>,
  reworkId: string | null | undefined,
  companyId: string
): Promise<string | null> {
  if (!reworkId) return null;
  const rework = await client
    .from("rework")
    .select("jobCorrectionId")
    .eq("id", reworkId)
    .eq("companyId", companyId)
    .maybeSingle();
  const jobCorrectionId = rework.data?.jobCorrectionId;
  if (!jobCorrectionId) return null;
  const correction = await client
    .from("jobCorrection")
    .select("name")
    .eq("id", jobCorrectionId)
    .eq("companyId", companyId)
    .maybeSingle();
  return correction.data?.name ?? null;
}

/** The job's corrections for an operation's part (its job make method). */
export async function getOperationCorrections(
  client: SupabaseClient<Database>,
  operationId: string,
  companyId: string
) {
  const operation = await client
    .from("jobOperation")
    .select("jobMakeMethodId")
    .eq("id", operationId)
    .eq("companyId", companyId)
    .single();
  if (operation.error || !operation.data.jobMakeMethodId) {
    return { data: [], error: operation.error };
  }
  return client
    .from("jobCorrection")
    .select("id, name, returnTo")
    .eq("jobMakeMethodId", operation.data.jobMakeMethodId)
    .eq("companyId", companyId)
    .order("order", { ascending: true });
}

export type CorrectionSuggestion = {
  jobId: string;
  triggeredAtJobOperationId: string;
  /** The recorded result, stored as the rework's reason. */
  reason: string;
  trackedEntityId: string | null;
  suggestedJobCorrectionId: string;
  corrections: {
    id: string;
    name: string;
    returnTo: string;
    maxAttempts: number | null;
    /** Earlier uses of this correction by the unit. */
    uses: number;
  }[];
};

/**
 * The correction a just-recorded step result maps to, with the unit's earlier
 * uses of it, or null when the result maps to none. A List value matches a
 * mapped value; a failed Inspection matches `inspectionFailedResult`; a
 * Measurement matches "Below Minimum" or "Above Maximum".
 */
export async function getCorrectionSuggestion(
  client: SupabaseClient<Database>,
  args: {
    jobOperationStepId: string;
    index: number;
    value?: string | null;
    numericValue?: number | null;
    booleanValue?: boolean | null;
    companyId: string;
  }
): Promise<CorrectionSuggestion | null> {
  const triggers = await client
    .from("jobCorrectionTrigger")
    .select("jobCorrectionId, listValue, measurementCondition")
    .eq("jobOperationStepId", args.jobOperationStepId)
    .eq("companyId", args.companyId);
  if (triggers.error || !triggers.data?.length) return null;

  const step = await client
    .from("jobOperationStep")
    .select("type, minValue, maxValue, operationId")
    .eq("id", args.jobOperationStepId)
    .eq("companyId", args.companyId)
    .single();
  if (step.error) return null;

  let match: { jobCorrectionId: string; reason: string } | undefined;
  if (step.data.type === "List") {
    const trigger = triggers.data.find(
      (t) => args.value && t.listValue === args.value
    );
    if (trigger && args.value) {
      match = { jobCorrectionId: trigger.jobCorrectionId, reason: args.value };
    }
  } else if (step.data.type === "Inspection") {
    // An Inspection records pass or fail; its `value` is the attached file.
    const trigger =
      args.booleanValue === false
        ? triggers.data.find((t) => t.listValue === inspectionFailedResult)
        : undefined;
    if (trigger) {
      match = {
        jobCorrectionId: trigger.jobCorrectionId,
        reason: "Failed inspection"
      };
    }
  } else if (
    step.data.type === "Measurement" &&
    args.numericValue !== null &&
    args.numericValue !== undefined
  ) {
    const condition =
      step.data.minValue !== null && args.numericValue < step.data.minValue
        ? "Below Minimum"
        : step.data.maxValue !== null && args.numericValue > step.data.maxValue
          ? "Above Maximum"
          : null;
    const trigger = condition
      ? triggers.data.find((t) => t.measurementCondition === condition)
      : undefined;
    if (trigger) {
      match = {
        jobCorrectionId: trigger.jobCorrectionId,
        reason: `${args.numericValue} (${condition})`
      };
    }
  }
  if (!match) return null;

  const operation = await client
    .from("jobOperation")
    .select("id, jobId, jobMakeMethodId")
    .eq("id", step.data.operationId)
    .eq("companyId", args.companyId)
    .single();
  if (operation.error || !operation.data.jobMakeMethodId) return null;

  const [corrections, jobMakeMethod] = await Promise.all([
    // Only the correction the result maps to: a result names its fix, so
    // the operation's other corrections are not offered here.
    client
      .from("jobCorrection")
      .select("id, name, returnTo, maxAttempts")
      .eq("id", match.jobCorrectionId)
      .eq("jobMakeMethodId", operation.data.jobMakeMethodId)
      .eq("companyId", args.companyId),
    client
      .from("jobMakeMethod")
      .select("requiresSerialTracking")
      .eq("id", operation.data.jobMakeMethodId)
      .eq("companyId", args.companyId)
      .single()
  ]);
  if (corrections.error || jobMakeMethod.error) return null;

  // A serial unit is the record's position in the unit axis.
  let trackedEntityId: string | null = null;
  const uses = new Map<string, number>();
  if (jobMakeMethod.data.requiresSerialTracking) {
    const entities = await getTrackedEntitiesByMakeMethodId(
      client,
      operation.data.jobMakeMethodId,
      args.companyId
    );
    trackedEntityId = entities.data?.[args.index]?.id ?? null;
  }
  if (trackedEntityId) {
    const scoped = await client
      .from("jobOperationTrackedEntity")
      .select("jobOperation!inner(reworkId)")
      .eq("trackedEntityId", trackedEntityId)
      .eq("companyId", args.companyId);
    const reworkIds = [
      ...new Set(
        (scoped.data ?? [])
          .map((row) => row.jobOperation?.reworkId)
          .filter((id): id is string => !!id)
      )
    ];
    if (reworkIds.length > 0) {
      const reworks = await client
        .from("rework")
        .select("jobCorrectionId")
        .in("id", reworkIds)
        .eq("companyId", args.companyId);
      for (const rework of reworks.data ?? []) {
        if (!rework.jobCorrectionId) continue;
        uses.set(
          rework.jobCorrectionId,
          (uses.get(rework.jobCorrectionId) ?? 0) + 1
        );
      }
    }
  }

  return {
    jobId: operation.data.jobId,
    triggeredAtJobOperationId: operation.data.id,
    reason: match.reason,
    trackedEntityId,
    suggestedJobCorrectionId: match.jobCorrectionId,
    corrections: corrections.data.map((correction) => ({
      ...correction,
      uses: uses.get(correction.id) ?? 0
    }))
  };
}

export async function getTrackedEntity(
  client: SupabaseClient<Database>,
  id: string
) {
  return client.from("trackedEntity").select("*").eq("id", id).single();
}

export async function getTrackedEntitiesByOperationId(
  client: SupabaseClient<Database>,
  operationId: string,
  companyId: string
) {
  const jobOperation = await client
    .from("jobOperation")
    .select("jobMakeMethodId")
    .eq("id", operationId)
    .eq("companyId", companyId)
    .single();

  if (jobOperation.error || !jobOperation.data.jobMakeMethodId)
    return {
      data: null,
      error: jobOperation.error
    };

  return getTrackedEntitiesByMakeMethodId(
    client,
    jobOperation.data.jobMakeMethodId,
    companyId
  );
}

export async function getTrackedInputs(
  client: SupabaseClient<Database>,
  trackedEntityId?: string
) {
  if (!trackedEntityId) return { data: [] };
  const [inputs, outputs] = await Promise.all([
    client.rpc("get_direct_descendants_of_tracked_entity_strict", {
      p_tracked_entity_id: trackedEntityId
    }),
    client.rpc("get_direct_ancestors_of_tracked_entity_strict", {
      p_tracked_entity_id: trackedEntityId
    })
  ]);

  // A scrapped descendant is no longer a live consumed input — the scrap flow
  // relieved its WIP and reopened the material requirement — so it must not
  // surface in the Unconsume/Scrap lists (which are built from these inputs).
  // Genealogy still sees it via the traceability lineage RPCs; this MES helper
  // intentionally hides it. An input given back by an Unconsume (it appears in
  // outputs as often as in inputs) is no longer inside the unit either.
  return {
    data: inputs.data
      ? netTrackedInputs(inputs.data, outputs.error ? [] : (outputs.data ?? []))
      : inputs.data,
    error: inputs.error
  };
}

export async function getThumbnailPathByItemId(
  client: SupabaseClient<Database>,
  itemId: string
) {
  const { data: item } = await client
    .from("item")
    .select("thumbnailPath, modelUploadId")
    .eq("id", itemId)
    .single();

  if (!item) return null;

  const { thumbnailPath, modelUploadId } = item;

  if (!modelUploadId) return thumbnailPath;

  const { data: modelUpload } = await client
    .from("modelUpload")
    .select("thumbnailPath")
    .eq("id", modelUploadId)
    .single();

  const modelUploadThumbnailPath = modelUpload?.thumbnailPath;

  if (!thumbnailPath && modelUploadThumbnailPath) {
    return modelUploadThumbnailPath;
  }
  return thumbnailPath;
}

export async function getWorkCenter(
  client: SupabaseClient<Database>,
  workCenterId: string,
  companyId: string
) {
  return client
    .from("workCentersWithBlockingStatus")
    .select(
      "id, name, isBlocked, blockingDispatchId, blockingDispatchReadableId"
    )
    .eq("id", workCenterId)
    .eq("companyId", companyId)
    .single();
}

export async function getWorkCentersByLocation(
  client: SupabaseClient<Database>,
  locationId: string
) {
  // Query both views and merge - workCenters has processes, workCentersWithBlockingStatus has blocking info
  const [workCentersResult, blockingStatusResult] = await Promise.all([
    client
      .from("workCenters")
      .select("*")
      .eq("locationId", locationId)
      .eq("active", true)
      .order("name", { ascending: true }),
    client
      .from("workCentersWithBlockingStatus")
      .select("id, isBlocked, blockingDispatchId, blockingDispatchReadableId")
      .eq("locationId", locationId)
      .eq("active", true)
  ]);

  if (workCentersResult.error) {
    return workCentersResult;
  }

  // Create a map of blocking status by work center id
  const blockingStatusMap = new Map(
    blockingStatusResult.data?.map((wc) => [wc.id, wc]) ?? []
  );

  // Merge the data
  const mergedData = workCentersResult.data?.map((wc) => {
    const blockingStatus = blockingStatusMap.get(wc.id);
    return {
      ...wc,
      isBlocked: blockingStatus?.isBlocked ?? false,
      blockingDispatchId: blockingStatus?.blockingDispatchId ?? null,
      blockingDispatchReadableId:
        blockingStatus?.blockingDispatchReadableId ?? null
    };
  });

  return { data: mergedData, error: null };
}

/**
 * The operator's people assignment (manning-board station) for a date. Multiple
 * rows are possible at multi-shift locations; callers take the first.
 */
export async function getMyPeopleAssignment(
  client: SupabaseClient<Database>,
  args: { companyId: string; employeeId: string; date: string }
) {
  return client
    .from("peopleAssignment")
    .select("id, workCenterId, shiftId")
    .eq("companyId", args.companyId)
    .eq("employeeId", args.employeeId)
    .eq("date", args.date);
}

export async function getWorkCentersByCompany(
  client: SupabaseClient<Database>,
  companyId: string
) {
  // Query both views and merge - workCenters has processes, workCentersWithBlockingStatus has blocking info
  const [workCentersResult, blockingStatusResult] = await Promise.all([
    client
      .from("workCenters")
      .select("*")
      .eq("companyId", companyId)
      .eq("active", true)
      .order("name", { ascending: true }),
    client
      .from("workCentersWithBlockingStatus")
      .select("id, isBlocked, blockingDispatchId, blockingDispatchReadableId")
      .eq("companyId", companyId)
      .eq("active", true)
  ]);

  if (workCentersResult.error) {
    return workCentersResult;
  }

  if (blockingStatusResult.error) {
    return { data: null, error: blockingStatusResult.error };
  }

  const blockingStatusMap = new Map(
    blockingStatusResult.data?.map((wc) => [wc.id, wc]) ?? []
  );

  const mergedData = workCentersResult.data?.map((wc) => {
    const blockingStatus = blockingStatusMap.get(wc.id);
    return {
      ...wc,
      isBlocked: blockingStatus?.isBlocked ?? false,
      blockingDispatchId: blockingStatus?.blockingDispatchId ?? null,
      blockingDispatchReadableId:
        blockingStatus?.blockingDispatchReadableId ?? null
    };
  });

  return { data: mergedData, error: null };
}

/** A record the operator must fix: the message is shown as it is. */
class StepRecordRefusal extends Error {}

type StepRecordInput = {
  jobOperationStepId: string;
  index: number;
  value?: string;
  numericValue?: number;
  booleanValue?: boolean;
  userValue?: string;
  files: StepFileInput[];
  /** The page sent every photo the record keeps. An older page sends none. */
  filesSent?: boolean;
};

const RECORD_VALUE_COLUMNS = [
  "value",
  "numericValue",
  "booleanValue",
  "userValue"
] as const;

/**
 * Writes step records and their photos in one transaction, or refuses all of
 * them. The steps are read under a lock here, so the photo list a record is
 * checked against is the one it is written under, and a photo counts only if
 * storage holds it as an image. The ids come from the form and this runs
 * outside RLS: every read and write is scoped to the company.
 */
async function writeStepRecords(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    records: StepRecordInput[];
    /** The batch's member operations: a step outside them is refused. */
    operationIds?: ReadonlySet<string>;
    /** One record: fields the request did not send keep their stored value. */
    keepUnsentValues: boolean;
  }
): Promise<{ error: unknown; refusal: string | null }> {
  const { companyId, userId, records } = args;
  try {
    await withTransaction(db, async (trx) => {
      const steps = await trx
        .selectFrom("jobOperationStep")
        .select(["id", "type", "operationId", "photoCaptures"])
        .where("id", "in", [
          ...new Set(records.map((r) => r.jobOperationStepId))
        ])
        .where("companyId", "=", companyId)
        .forShare()
        .execute();
      const stepById = new Map(steps.map((step) => [step.id, step]));

      // The records written again, locked before their photos are read: a
      // photo a record already holds stays as it is, wherever it is stored.
      const recordKey = (jobOperationStepId: string, index: number) =>
        `${jobOperationStepId}\n${index}`;
      const existingRecords = await trx
        .selectFrom("jobOperationStepRecord")
        .select(["id", "jobOperationStepId", "index"])
        .where("companyId", "=", companyId)
        .where((eb) =>
          eb.or(
            records.map((record) =>
              eb.and([
                eb("jobOperationStepId", "=", record.jobOperationStepId),
                eb("index", "=", record.index)
              ])
            )
          )
        )
        .orderBy("id")
        .forUpdate()
        .execute();
      const heldFiles =
        existingRecords.length === 0
          ? []
          : await trx
              .selectFrom("jobOperationStepRecordFile")
              .select(["stepRecordId", "path", "photoCaptureId"])
              .where(
                "stepRecordId",
                "in",
                existingRecords.map((record) => record.id)
              )
              .where("companyId", "=", companyId)
              .execute();
      const heldByRecord = new Map(
        existingRecords.map((existing) => [
          recordKey(existing.jobOperationStepId, existing.index),
          heldFiles.filter((file) => file.stepRecordId === existing.id)
        ])
      );

      const submitted = records.map((record) =>
        submittedStepFiles(record.files, record.value)
      );
      const stored = await findStoredContentTypes(trx, {
        bucket: getCompanyPrivateBucket(companyId),
        names: submitted.flat().map((file) => file.path)
      });

      const checked = records.map((record, i) => {
        const step = stepById.get(record.jobOperationStepId);
        if (
          !step ||
          (args.operationIds && !args.operationIds.has(step.operationId))
        ) {
          log.warning("writeStepRecords: step not found in company or batch", {
            companyId,
            jobOperationStepId: record.jobOperationStepId
          });
          throw new StepRecordRefusal(
            args.operationIds
              ? "A step is not part of this batch"
              : "Job operation step not found"
          );
        }
        const held =
          heldByRecord.get(
            recordKey(record.jobOperationStepId, record.index)
          ) ?? [];
        const sentFiles = submitted[i] ?? [];
        // An older page sends no photos, or its one photo as the value
        // (`submittedStepFiles`). With neither, its re-record keeps the
        // record's photos; only the record window removes one.
        const keepsHeldFiles =
          args.keepUnsentValues && !record.filesSent && sentFiles.length === 0;
        const files =
          step.type !== "Inspection"
            ? record.files
            : keepsHeldFiles
              ? held.filter((file) =>
                  isCurrentStepFile(step.photoCaptures, file.photoCaptureId)
                )
              : sentFiles;
        const check = checkStepFiles({
          stepType: step.type,
          photoCaptures: step.photoCaptures,
          files,
          stored,
          held,
          pathPrefix: `${companyId}/job/${step.operationId}/${step.id}/`
        });
        if (!check.ok) throw new StepRecordRefusal(check.refusal);
        // The record window refuses an empty measurement; repeat it here.
        if (
          args.keepUnsentValues &&
          step.type === "Measurement" &&
          record.numericValue === undefined
        ) {
          throw new StepRecordRefusal("Enter the measurement");
        }
        // The operator chooses the result; a missing one is never a fail.
        if (step.type === "Inspection" && record.booleanValue === undefined) {
          throw new StepRecordRefusal("Choose Pass or Fail");
        }
        return { record, step, files: check.files };
      });

      const sent = (column: (typeof RECORD_VALUE_COLUMNS)[number]) =>
        !args.keepUnsentValues || records.some((r) => r[column] !== undefined);
      const written = await trx
        .insertInto("jobOperationStepRecord")
        .values(
          checked.map(({ record, step }) => ({
            jobOperationStepId: record.jobOperationStepId,
            index: record.index,
            // An Inspection photo lives only in its step files.
            value: step.type === "Inspection" ? null : (record.value ?? null),
            numericValue: record.numericValue ?? null,
            booleanValue: record.booleanValue ?? null,
            userValue: record.userValue ?? null,
            companyId,
            createdBy: userId
          }))
        )
        .onConflict((oc) =>
          oc.columns(["jobOperationStepId", "index"]).doUpdateSet((eb) => ({
            ...Object.fromEntries(
              RECORD_VALUE_COLUMNS.filter(sent).map((column) => [
                column,
                eb.ref(`excluded.${column}`)
              ])
            ),
            createdBy: eb.ref("excluded.createdBy"),
            updatedBy: eb.ref("excluded.createdBy"),
            updatedAt: datetime.timestamp()
          }))
        )
        .returning(["id", "jobOperationStepId"])
        .execute();
      const recordIdByStep = new Map(
        written.map((row) => [row.jobOperationStepId, row.id])
      );

      await writeStepFiles(trx, {
        companyId,
        userId,
        // Only an Inspection step's photos change: a step whose type has
        // changed since keeps the photos it was recorded with.
        records: checked.flatMap(({ step, files }) => {
          const stepRecordId = recordIdByStep.get(step.id);
          return stepRecordId && step.type === "Inspection"
            ? [{ stepRecordId, files, photoCaptures: step.photoCaptures }]
            : [];
        })
      });
    });
    return { error: null, refusal: null };
  } catch (error) {
    if (error instanceof StepRecordRefusal) {
      return { error: null, refusal: error.message };
    }
    // The path is another record's photo.
    if (isUniqueViolation(error)) {
      return { error: null, refusal: "A photo is not part of this step" };
    }
    return { error, refusal: null };
  }
}

/**
 * `refusal` is a message for the operator: a Measurement step was sent with no
 * value, or an Inspection step without its required photos.
 */
export async function insertAttributeRecord(
  db: Kysely<KyselyDatabase>,
  data: Omit<z.infer<typeof stepRecordValidator>, "trackedEntityId"> & {
    companyId: string;
    createdBy: string;
  }
) {
  const { companyId, createdBy, ...record } = data;
  return writeStepRecords(db, {
    companyId,
    userId: createdBy,
    records: [record],
    keepUnsentValues: true
  });
}

/**
 * The batch view's Record: one step written for several members in one upsert,
 * at record set 0 (batch members are never serial-tracked, so each job has one
 * set). A step outside the batch's member operations is refused.
 */
export async function insertBatchStepRecords(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: {
    batchId: string;
    companyId: string;
    createdBy: string;
    records: z.infer<typeof batchStepRecordsValidator>["records"];
  }
) {
  const members = await client
    .from("jobOperation")
    .select("id")
    .eq("jobOperationBatchId", args.batchId)
    .eq("companyId", args.companyId);
  if (members.error) return { error: members.error, refusal: null };

  return writeStepRecords(db, {
    companyId: args.companyId,
    userId: args.createdBy,
    records: args.records.map((record) => ({ ...record, index: 0 })),
    operationIds: new Set((members.data ?? []).map((m) => m.id)),
    keepUnsentValues: false
  });
}

/**
 * Manager override: record every step of an operation that has no record yet for this unit
 * index, in one write. Records carry no captured value (booleanValue/numericValue/etc. left
 * null) — the override marks steps done without their data capture, which is the point of an
 * override. Already-recorded steps are skipped (ignoreDuplicates) so it never overwrites real
 * operator data. Gated at the route on the Production DELETE permission.
 */
export async function completeAllStepsForUnit(
  client: SupabaseClient<Database>,
  args: {
    operationId: string;
    index: number;
    companyId: string;
    createdBy: string;
  }
): Promise<{
  data: {
    count: number;
    skippedForPhotos: number;
    backflushError: Error | null;
  } | null;
  error: PostgrestError | null;
}> {
  // Scope by companyId: this runs with the service-role client (RLS bypassed) and
  // operationId comes from the request, so the tenant filter is the only guard against
  // reading or stamping another company's steps.
  const steps = await client
    .from("jobOperationStep")
    .select("id, type, photoCaptures, jobOperationStepRecord(index)")
    .eq("operationId", args.operationId)
    .eq("companyId", args.companyId);
  if (steps.error) return { data: null, error: steps.error };

  const unrecorded = (steps.data ?? []).filter(
    (s) => !(s.jobOperationStepRecord ?? []).some((r) => r.index === args.index)
  );
  // A required photo has no override: the operator still takes it.
  const needsPhotos = (s: (typeof unrecorded)[number]) =>
    s.type === "Inspection" && hasRequiredPhoto(s.photoCaptures);
  const missing = unrecorded.filter((s) => !needsPhotos(s));
  const skippedForPhotos = unrecorded.length - missing.length;
  if (missing.length === 0) {
    return {
      data: { count: 0, skippedForPhotos, backflushError: null },
      error: null
    };
  }

  const insert = await client.from("jobOperationStepRecord").upsert(
    missing.map((s) => ({
      jobOperationStepId: s.id,
      index: args.index,
      companyId: args.companyId,
      createdBy: args.createdBy
    })),
    { onConflict: "jobOperationStepId, index", ignoreDuplicates: true }
  );
  if (insert.error) return { data: null, error: insert.error };

  // The override marks steps done without their per-step data capture, so it
  // must still consume the untracked materials those steps own for this unit —
  // otherwise recording via the override under-issues vs. recording step by step
  // (which backflushes on every record). The backflush is idempotent and
  // operation-wide, so one call after the inserts tops up this unit's shortfall.
  // Non-blocking: a failure (e.g. insufficient stock) leaves parts manually
  // issuable, matching the per-step record path.
  const backflush = await backflushUntrackedMaterialsOnStepRecord(client, {
    jobOperationStepId: missing[0].id,
    companyId: args.companyId,
    userId: args.createdBy
  });

  return {
    data: {
      count: missing.length,
      skippedForPhotos,
      backflushError: backflush.error ?? null
    },
    error: null
  };
}

export async function insertReworkQuantity(
  client: SupabaseClient<Database>,
  data: z.infer<typeof nonScrapQuantityValidator> & {
    companyId: string;
    createdBy: string;
  }
) {
  const {
    trackedEntityId: _trackedEntityId,
    trackingType: _trackingType,
    ...insert
  } = data;

  return client
    .from("productionQuantity")
    .insert(
      sanitize({
        ...insert,
        type: "Rework" as const
      })
    )
    .select("*");
}

// The tracked entity is recorded by the issue path, not on productionQuantity.
function withoutTracking<
  T extends { trackedEntityId?: unknown; trackingType?: unknown }
>(data: T): Omit<T, "trackedEntityId" | "trackingType"> {
  const { trackedEntityId: _entity, trackingType: _tracking, ...rest } = data;
  return rest;
}

export async function insertProductionQuantity(
  client: SupabaseClient<Database>,
  data: z.infer<typeof nonScrapQuantityValidator> & {
    companyId: string;
    createdBy: string;
    // Provenance links for inspection-driven completions (the partial UNIQUE
    // index on inspectionSampleId is the double-count guard).
    inspectionId?: string;
    inspectionSampleId?: string;
  },
  /** Which surface posted it. Telemetry only — the row cannot tell. */
  source: WorkSource = "mes"
) {
  const result = await client
    .from("productionQuantity")
    .insert(
      sanitize({
        ...withoutTracking(data),
        type: "Production" as const
      })
    )
    .select("*");

  const inserted = result.data?.[0];
  if (inserted) {
    trackWorkEvent("production_quantity_reported", {
      companyId: data.companyId,
      userId: data.createdBy,
      productionQuantityId: inserted.id,
      jobOperationId: data.jobOperationId,
      quantity: data.quantity,
      source
    });
  }

  return result;
}

export async function insertScrapQuantity(
  client: SupabaseClient<Database>,
  data: z.infer<typeof scrapQuantityValidator> & {
    companyId: string;
    createdBy: string;
    inspectionId?: string;
    inspectionSampleId?: string;
  }
) {
  return client
    .from("productionQuantity")
    .insert(
      sanitize({
        ...withoutTracking(data),
        type: "Scrap" as const
      })
    )
    .select("*");
}

/**
 * Posts the events a press ended (machine cost to WIP), as an operator's own
 * End posts theirs. Batch timers post at batch completion, so they are left.
 * A failure is logged, never thrown: the operation-finish catch-up posts what
 * is still unposted.
 */
export async function postEndedProductionEvents(
  client: SupabaseClient<Database>,
  args: { companyId: string; userId: string; ids: string[] }
) {
  if (args.ids.length === 0) return;
  const events = await client
    .from("productionEvent")
    .select("id")
    .in("id", args.ids)
    .eq("companyId", args.companyId)
    .is("jobOperationBatchId", null);
  if (events.error) {
    log.error("Failed to read the events a press ended", {
      companyId: args.companyId,
      error: events.error
    });
    return;
  }
  const caller = { companyId: args.companyId, userId: args.userId };
  for (const event of events.data ?? []) {
    await postEventTime(caller, event.id);
  }
}

/**
 * Posts an ended event's time to the GL. An event the posting refused or
 * skipped (`success: false`) stays unposted: it is logged, not thrown, and the
 * operation-finish and job-completion catch-ups post it later.
 */
async function postEventTime(
  caller: { companyId: string; userId: string },
  productionEventId: string
) {
  const posted = await erpPosting("post-production-event", caller, {
    productionEventId
  });
  if (posted.error) {
    log.error("Failed to post a production event", {
      companyId: caller.companyId,
      productionEventId,
      error: posted.error
    });
  } else if (posted.data.success === false) {
    log.warning("A production event was not posted", {
      companyId: caller.companyId,
      productionEventId,
      reason: posted.data.reason
    });
  }
}

export async function endProductionEventsForJobOperation(
  client: SupabaseClient<Database>,
  args: {
    jobOperationId: string;
    employeeId: string;
    companyId: string;
  }
) {
  return client
    .from("productionEvent")
    .update({ endTime: new Date().toISOString(), updatedBy: args.employeeId })
    .eq("jobOperationId", args.jobOperationId)
    .is("endTime", null)
    .eq("employeeId", args.employeeId)
    .eq("companyId", args.companyId);
}

export async function endProductionEvents(
  client: SupabaseClient<Database>,
  args: { companyId: string; employeeId: string; endTime: string }
) {
  return client
    .from("productionEvent")
    .update({
      endTime: args.endTime
    })
    .is("endTime", null)
    .eq("employeeId", args.employeeId)
    .eq("companyId", args.companyId);
}

/** Ends every open event on the work center; returns the ended ids to post. */
export async function endProductionEventsByWorkCenter(
  client: SupabaseClient<Database>,
  args: { workCenterId: string; companyId: string; endTime: string }
) {
  return client
    .from("productionEvent")
    .update({
      endTime: args.endTime
    })
    .is("endTime", null)
    .eq("workCenterId", args.workCenterId)
    .eq("companyId", args.companyId)
    .select("id");
}

type JobMethod = {
  id: string;
  methodMaterialId: string;
  parentMaterialId: string | null;
  [key: string]: unknown;
};

type JobMethodTreeItem = {
  id: string;
  data: JobMethod;
  children: JobMethodTreeItem[];
};

function arrayToTree(items: JobMethod[]): JobMethodTreeItem[] {
  const rootItems: JobMethodTreeItem[] = [];
  const lookup: { [id: string]: JobMethodTreeItem } = {};

  for (const item of items) {
    const itemId = item.methodMaterialId;
    const parentId = item.parentMaterialId;

    if (!Object.prototype.hasOwnProperty.call(lookup, itemId)) {
      // @ts-expect-error - building tree incrementally
      lookup[itemId] = { id: itemId, children: [] };
    }

    lookup[itemId].data = item;

    const treeItem = lookup[itemId];

    if (parentId === null || parentId === undefined) {
      rootItems.push(treeItem);
    } else {
      if (!Object.prototype.hasOwnProperty.call(lookup, parentId)) {
        // @ts-expect-error - building tree incrementally
        lookup[parentId] = { id: parentId, children: [] };
      }
      lookup[parentId].children.push(treeItem);
    }
  }
  return rootItems;
}

/**
 * Fetches the job method tree and generates BOM IDs.
 * Returns a map of methodMaterialId to hierarchical BOM ID (e.g., "1.2.3").
 */
export async function getJobMethodBomIdMap(
  client: SupabaseClient<Database>,
  jobId: string
): Promise<Map<string, string>> {
  const result = await client.rpc("get_job_method", { jid: jobId });

  if (result.error || !result.data?.length) {
    return new Map();
  }

  const tree = arrayToTree(result.data as unknown as JobMethod[]);
  if (tree.length === 0) {
    return new Map();
  }

  // Flatten tree and generate BOM IDs
  const flatMethods: FlatTree<JobMethod> = flattenTree(tree[0]);
  const bomIds = generateBomIds(flatMethods);

  // Create map of methodMaterialId to BOM ID
  const bomIdMap = new Map<string, string>();
  flatMethods.forEach((node, index) => {
    bomIdMap.set(node.data.methodMaterialId, bomIds[index]);
  });

  return bomIdMap;
}

/**
 * Stamp the schedule as outdated so the debounced replan wave regenerates the
 * affected location. Mirrors production.service.ts's helper (ERP) — used here
 * when a MES maintenance dispatch changes a work center's downtime window.
 */
export async function notifyScheduleInputsChanged(
  companyId: string,
  kind:
    | "ability"
    | "shift"
    | "employee-shift"
    | "work-center"
    | "location"
    | "reorder"
    | "people",
  reason: string,
  entityId?: string
) {
  const { trigger } = await import("@carbon/jobs");
  await trigger("schedule-inputs-changed", {
    companyId,
    kind,
    reason,
    entityId
  });
}
