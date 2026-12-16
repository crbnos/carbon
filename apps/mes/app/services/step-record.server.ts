// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A work-instruction step recorded for one unit (`x+/record.tsx`), or every
// step left for one unit at once (`x+/steps.complete-all.tsx`). The route
// authenticates and passes its client in.

import { error, success } from "@carbon/auth";
import { flash } from "@carbon/auth/session.server";
import type { Database } from "@carbon/database";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { validationError, validator } from "@carbon/form";
import { batchTrigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import type { SupabaseClient } from "@supabase/supabase-js";
import { data } from "react-router";
import { stepRecordValidator } from "#/services/models";
import {
  abilityBlockRefusal,
  completeAllStepsForUnit,
  getCorrectionSuggestion,
  insertAttributeRecord
} from "#/services/operations.service";
import { resolveWorkUnit } from "#/services/work-unit.server";

const log = getLogger("mes");

/**
 * Queues the issue of the untracked parts recorded steps own (the
 * `step-record-backflush` job). The records have committed: a failed send is
 * logged and never fails them, and the parts stay manually issuable.
 */
export async function queueStepRecordBackflush(
  jobOperationStepIds: string[],
  { companyId, userId }: { companyId: string; userId: string }
) {
  if (jobOperationStepIds.length === 0) return;
  try {
    await batchTrigger(
      "step-record-backflush",
      jobOperationStepIds.map((jobOperationStepId) => ({
        payload: { jobOperationStepId, companyId, userId }
      }))
    );
  } catch (error) {
    log.error("Queueing the step record backflush failed", {
      error,
      jobOperationStepIds
    });
  }
}

export async function recordStep(
  deps: {
    client: SupabaseClient<Database>;
    db: () => Kysely<KyselyDatabase>;
  },
  {
    request,
    companyId,
    userId
  }: { request: Request; companyId: string; userId: string }
) {
  const serviceRole = deps.client;
  const formData = await request.formData();
  const validation = await validator(stepRecordValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }
  const { trackedEntityId, ...record } = validation.data;

  // A missing step is left to insertAttributeRecord's not-found refusal.
  const step = await serviceRole
    .from("jobOperationStep")
    .select("operationId")
    .eq("id", record.jobOperationStepId)
    .eq("companyId", companyId)
    .maybeSingle();

  // A serial step is recorded for an open unit the request names; its index
  // is that unit's place in the axis. A tablet on an older page sends only
  // the index: on a first operation that still names the unit.
  const work = step.data
    ? await resolveWorkUnit({
        client: serviceRole,
        companyId,
        operationId: step.data.operationId,
        requestedUnitId: trackedEntityId,
        legacyUnitIndex: trackedEntityId ? undefined : record.index,
        mode: "require"
      })
    : null;
  if (work?.kind === "refuse") {
    return data({}, await flash(request, error(null, work.message)));
  }
  const index = work?.kind === "unit" ? work.unitIndex : record.index;

  const refusal = step.data
    ? await abilityBlockRefusal(serviceRole, {
        operationId: step.data.operationId,
        employeeId: userId,
        companyId
      })
    : null;
  if (refusal) {
    return data({}, await flash(request, error(null, refusal)));
  }

  const attributeRecord = await insertAttributeRecord(deps.db(), {
    ...record,
    index,
    companyId,
    createdBy: userId
  });

  if (attributeRecord.refusal) {
    return data({}, await flash(request, error(null, attributeRecord.refusal)));
  }

  if (attributeRecord.error) {
    return data(
      {},
      await flash(
        request,
        error(attributeRecord.error, "Failed to record attribute")
      )
    );
  }

  // Recording a step auto-issues one unit's worth of the untracked materials that
  // step owns — a step-assigned part when its step is recorded, or a loose part
  // (unassigned) on the operation's first step. The operator builds unit by unit
  // and never scans these. A backflush failure (e.g. insufficient stock) never
  // blocks the record; the part just stays manually issuable.
  await queueStepRecordBackflush([record.jobOperationStepId], {
    companyId,
    userId
  });

  // A result mapped to a correction asks the operator to confirm it.
  const correction = await getCorrectionSuggestion(serviceRole, {
    jobOperationStepId: record.jobOperationStepId,
    index,
    value: record.value,
    numericValue: record.numericValue,
    booleanValue: record.booleanValue,
    companyId
  });

  return data(
    { success: true, correction },
    await flash(request, success("Attribute recorded successfully"))
  );
}

/**
 * A manager records every step left for one unit (the route checks the
 * Production delete permission). A serial unit is the open unit the request
 * names, as for one step; the record key is its place in the axis.
 */
export async function completeAllSteps(
  deps: { client: SupabaseClient<Database> },
  {
    request,
    companyId,
    userId
  }: { request: Request; companyId: string; userId: string }
) {
  const formData = await request.formData();
  const operationId = formData.get("operationId")?.toString();
  const trackedEntityId = formData.get("trackedEntityId")?.toString() || null;
  const index = Number.parseInt(formData.get("index")?.toString() ?? "", 10);
  const missing = async () =>
    data(
      { success: false },
      await flash(request, error(null, "Missing operation or unit"))
    );
  if (!operationId) return missing();

  const work = await resolveWorkUnit({
    client: deps.client,
    companyId,
    operationId,
    requestedUnitId: trackedEntityId,
    legacyUnitIndex: trackedEntityId || Number.isNaN(index) ? undefined : index,
    mode: "require"
  });
  if (work.kind === "refuse") {
    return data(
      { success: false },
      await flash(request, error(null, work.message))
    );
  }
  const unitIndex = work.kind === "unit" ? work.unitIndex : index;
  if (Number.isNaN(unitIndex)) return missing();

  const result = await completeAllStepsForUnit(deps.client, {
    operationId,
    index: unitIndex,
    companyId,
    createdBy: userId
  });

  if (result.error) {
    return data(
      { success: false },
      await flash(request, error(result.error, "Failed to complete all steps"))
    );
  }

  // The override marks steps done without their data capture: it still
  // issues the parts those steps own, as recording each would.
  if (result.data?.recordedStepId) {
    await queueStepRecordBackflush([result.data.recordedStepId], {
      companyId,
      userId
    });
  }

  // Lingui does not extract `*.server.*` files, so these flashes, like their
  // neighbours, are English; the notice for steps that need photos or results
  // still words one and several apart. A flash has no warning kind: it is the
  // toast's second line.
  const skipped = result.data?.skippedForPhotos ?? 0;
  return data(
    { success: true },
    await flash(request, {
      ...success(`Completed ${result.data?.count ?? 0} remaining step(s)`),
      ...(skipped > 0 && {
        description:
          skipped === 1
            ? "1 step needs photos or results"
            : `${skipped} steps need photos or results`
      })
    })
  );
}
