// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import {
  abilityBlockRefusal,
  deleteStepRecord
} from "#/services/operations.service";

export async function action({ params, request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId } = await authorize(request, {});
  const { id } = params;

  if (!id) {
    throw notFound("Attribute ID is required");
  }

  const serviceRole = await getCarbonServiceRole();

  const record = await serviceRole
    .from("jobOperationStepRecord")
    .select("jobOperationStep(operationId)")
    .eq("id", id)
    .eq("companyId", companyId)
    .maybeSingle();
  const operationId = record.data?.jobOperationStep?.operationId;
  const refusal = operationId
    ? await abilityBlockRefusal(serviceRole, {
        operationId,
        employeeId: userId,
        companyId
      })
    : null;
  if (refusal) {
    return data({ success: false }, await flash(request, error(null, refusal)));
  }

  // A result step's results go with its record, in one transaction.
  const attributeDelete = await deleteStepRecord(getDatabaseClient(), {
    id,
    companyId,
    userId
  }).catch((cause: unknown) => ({ deleted: false, cause }));

  if (!attributeDelete.deleted) {
    return data(
      { success: false },
      await flash(
        request,
        error(
          "cause" in attributeDelete ? attributeDelete.cause : null,
          "Failed to delete step"
        )
      )
    );
  }

  return data(
    { success: true },
    await flash(request, success("Step deleted successfully"))
  );
}
