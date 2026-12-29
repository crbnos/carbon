// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { batchRecordPermission } from "@carbon/api/postings";
import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import { batchStepRecordsValidator } from "#/services/models";
import {
  abilityBlockRefusal,
  insertBatchStepRecords
} from "#/services/operations.service";
import { queueStepRecordBackflush } from "#/services/step-record.server";

/**
 * Records one work-instruction step for several batch members at once — the
 * batch view's counterpart of x+/record, with the same per-step backflush.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId } = await authorize(request, batchRecordPermission);
  const { batchId } = params;
  if (!batchId) throw new Error("Batch ID is required");

  const validation = await validator(batchStepRecordsValidator).validate(
    await request.formData()
  );
  if (validation.error) {
    return validationError(validation.error);
  }

  const serviceRole = await getCarbonServiceRole();

  // Every member runs the batch's one process, so one member's check covers
  // the whole batch.
  const member = await serviceRole
    .from("jobOperation")
    .select("id")
    .eq("jobOperationBatchId", batchId)
    .eq("companyId", companyId)
    .limit(1)
    .maybeSingle();
  const abilityRefusal = member.data
    ? await abilityBlockRefusal(serviceRole, {
        operationId: member.data.id,
        employeeId: userId,
        companyId
      })
    : null;
  if (abilityRefusal) {
    return data({}, await flash(request, error(null, abilityRefusal)));
  }

  const inserted = await insertBatchStepRecords(
    serviceRole,
    getDatabaseClient(),
    {
      batchId,
      companyId,
      createdBy: userId,
      records: validation.data.records
    }
  );
  if (inserted.refusal) {
    return data({}, await flash(request, error(null, inserted.refusal)));
  }
  if (inserted.error) {
    return data(
      {},
      await flash(request, error(inserted.error, "Failed to record step"))
    );
  }

  // One backflush per recorded step, as if each job had recorded its own.
  await queueStepRecordBackflush(
    validation.data.records.map((record) => record.jobOperationStepId),
    { companyId, userId }
  );

  return data(
    { success: true },
    await flash(
      request,
      success(`Recorded for ${validation.data.records.length} jobs`)
    )
  );
}
