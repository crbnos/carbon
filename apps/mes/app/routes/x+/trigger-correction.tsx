// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { postingGate } from "@carbon/api/postings";
import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { erpPosting } from "#/services/erp";
import { triggerCorrectionValidator } from "#/services/models";
import { resolveWorkUnit } from "#/services/work-unit.server";

/** Sends a unit through the correction the operator confirmed. */
export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.all(
      postingGate("trigger-correction"),
      postingGate("recalculate")
    )
  );

  const formData = await request.formData();
  const validation = await validator(triggerCorrectionValidator).validate(
    formData
  );
  if (validation.error) {
    return validationError(validation.error);
  }

  const { trackedEntityId, ...correction } = validation.data;

  const work = trackedEntityId
    ? await resolveWorkUnit({
        client: getCarbonServiceRole(),
        companyId,
        operationId: correction.triggeredAtJobOperationId,
        requestedUnitId: trackedEntityId,
        mode: "member"
      })
    : null;
  if (work?.kind === "refuse") {
    return data(
      { success: false },
      await flash(request, error(null, work.message))
    );
  }
  const unitId = work?.kind === "unit" ? work.unitId : trackedEntityId;

  const result = await erpPosting(
    "trigger-correction",
    { companyId, userId, client },
    {
      ...correction,
      trackedEntityIds: unitId ? [unitId] : undefined
    }
  );

  if (result.error) {
    return data(
      { success: false },
      await flash(request, error(result.error, "Failed to start correction"))
    );
  }

  // The correction's operations and materials change what the job needs.
  await erpPosting(
    "recalculate",
    { companyId, userId, client },
    { type: "jobRequirements", id: correction.jobId }
  );

  return data(
    { success: true },
    await flash(request, success("Correction started"))
  );
}
