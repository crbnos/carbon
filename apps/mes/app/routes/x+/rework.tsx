// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { jobFinishPermission } from "@carbon/api/postings";
import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import { nonScrapQuantityValidator } from "#/services/models";
import {
  abilityBlockRefusal,
  insertReworkQuantity
} from "#/services/operations.service";
import { resolveWorkUnit } from "#/services/work-unit.server";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    jobFinishPermission
  );

  const formData = await request.formData();
  const validation = await validator(nonScrapQuantityValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const serviceRole = await getCarbonServiceRole();
  const work = await resolveWorkUnit({
    client: serviceRole,
    companyId,
    operationId: validation.data.jobOperationId,
    requestedUnitId: validation.data.trackedEntityId,
    mode: "require"
  });
  if (work.kind === "refuse") {
    return data({}, await flash(request, error(null, work.message)));
  }

  const refusal = await abilityBlockRefusal(serviceRole, {
    operationId: validation.data.jobOperationId,
    employeeId: userId,
    companyId
  });
  if (refusal) {
    return data({}, await flash(request, error(null, refusal)));
  }

  const insertRework = await insertReworkQuantity(
    { client, db: getDatabaseClient },
    {
      ...validation.data,
      trackedEntityId:
        work.kind === "unit" ? work.unitId : validation.data.trackedEntityId,
      companyId,
      createdBy: userId
    }
  );

  if (insertRework.error) {
    return data(
      {},
      await flash(
        request,
        "status" in insertRework && insertRework.status === 422
          ? error(null, insertRework.error.message)
          : error(insertRework.error, "Failed to record rework quantity")
      )
    );
  }

  return data(
    insertRework.data,
    await flash(request, success("Rework quantity recorded successfully"))
  );
}
