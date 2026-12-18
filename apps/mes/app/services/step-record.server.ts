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
import { recordStep as recordStepResult } from "@carbon/lib/production/step-record";
import { getLogger } from "@carbon/logger";
import type { SupabaseClient } from "@supabase/supabase-js";
import { data } from "react-router";
import { stepRecordValidator } from "#/services/models";
import { completeAllStepsForUnit } from "#/services/operations.service";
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
  const formData = await request.formData();
  const validation = await validator(stepRecordValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const recorded = await recordStepResult(
    { serviceRole: deps.client, db: deps.db },
    { ...validation.data, companyId, userId }
  );
  if (!recorded.ok) {
    return data(
      {},
      await flash(request, error(recorded.cause ?? null, recorded.message))
    );
  }

  // Recording a step auto-issues one unit's worth of the untracked materials that
  // step owns — a step-assigned part when its step is recorded, or a loose part
  // (unassigned) on the operation's first step. The operator builds unit by unit
  // and never scans these. A backflush failure (e.g. insufficient stock) never
  // blocks the record; the part just stays manually issuable.
  await queueStepRecordBackflush([validation.data.jobOperationStepId], {
    companyId,
    userId
  });

  return data(
    { success: true, correction: recorded.correction },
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
