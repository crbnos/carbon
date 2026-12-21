// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The required-scan check (`companySettings.requireTrackedMaterialsIssued`):
// one read of the tracked materials a completion needs issued, for the MES
// completions and the ERP's `completeOperation` and `completeJob`.

import { type Database, fetchAllByIds } from "@carbon/database";
import { getLogger } from "@carbon/logger";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import {
  batchRequiredScanMessage,
  firstOpenOperationIds,
  issuedByJobMaterial,
  jobCompletionScanShortfall,
  netTrackedInputs,
  requiredScanMessage,
  requiredScanShortfall
} from "./required-scans";

const log = getLogger("lib", "required-scans");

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

/**
 * When the company requires tracked materials to be issued, the message that
 * refuses a job-level completion to a cumulative `quantityComplete` while any
 * serial or batch material is issued short of what the backflush would take
 * for it. The backflush skips tracked materials and the remainder sweep then
 * returns their picked lots, so without this gate the job completes with its
 * tracked parts back on the shelf. A failed read refuses.
 */
export async function getJobCompletionScanShortfall(
  client: SupabaseClient<Database>,
  args: { companyId: string; jobId: string; quantityComplete: number }
): Promise<{ message: string | null; error: unknown | null }> {
  const { companyId, jobId, quantityComplete } = args;
  const fail = (what: string, error: unknown) => {
    log.error("getJobCompletionScanShortfall: a read failed", {
      read: what,
      companyId,
      jobId,
      error
    });
    return { message: REQUIRED_SCAN_CHECK_FAILED, error };
  };

  const [settings, job] = await Promise.all([
    client
      .from("companySettings")
      .select("requireTrackedMaterialsIssued")
      .eq("id", companyId)
      .maybeSingle(),
    client
      .from("job")
      .select("quantity")
      .eq("id", jobId)
      .eq("companyId", companyId)
      .maybeSingle()
  ]);
  if (settings.error) return fail("reading company settings", settings.error);
  if (!settings.data?.requireTrackedMaterialsIssued) {
    return { message: null, error: null };
  }
  if (job.error) return fail("reading the job", job.error);
  // A missing job is refused by the completion itself.
  if (!job.data) return { message: null, error: null };

  // The same lines `backflush_job_materials` would take, less the untracked.
  // Paged: a kit can hold more tracked lines than the row cap.
  const materials = await fetchAllByIds([jobId], (batch) =>
    client
      .from("jobMaterial")
      .select("id, itemId, estimatedQuantity, quantityIssued")
      .in("jobId", batch)
      .eq("companyId", companyId)
      .in("itemType", ["Material", "Part", "Consumable"])
      .neq("methodType", "Make to Order")
      .or("requiresSerialTracking.eq.true,requiresBatchTracking.eq.true")
      .order("id")
  );
  if (materials.error)
    return fail("reading tracked materials", materials.error);

  const short = jobCompletionScanShortfall({
    materials: materials.data ?? [],
    jobQuantity: Number(job.data.quantity ?? 0),
    quantityComplete
  });
  if (short.length === 0) return { message: null, error: null };

  const items = await client
    .from("item")
    .select("id, readableId, readableIdWithRevision")
    .in("id", [...new Set(short.map((row) => row.material.itemId))])
    .eq("companyId", companyId);
  if (items.error) return fail("reading item ids", items.error);
  const readableIdById = new Map(
    (items.data ?? []).map((item) => [
      item.id,
      item.readableIdWithRevision ?? item.readableId
    ])
  );

  return {
    message: requiredScanMessage(
      short.map((row) => ({
        itemReadableId:
          readableIdById.get(row.material.itemId) ?? row.material.itemId,
        issued: row.issued,
        required: row.required
      }))
    ),
    error: null
  };
}
