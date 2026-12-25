// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { jobFinishPermission } from "@carbon/api/postings";
import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import { finishValidator } from "#/services/models";
import {
  abilityBlockRefusal,
  finishJobOperation,
  getRequiredScanShortfall
} from "#/services/operations.service";
import { readOrigin } from "#/utils/origin";
import { path } from "#/utils/path";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { userId, companyId } = await authorize(request, jobFinishPermission);

  const formData = await request.formData();
  const validation = await validator(finishValidator).validate(formData);
  const serviceRole = await getCarbonServiceRole();

  if (validation.error) {
    return validationError(validation.error);
  }

  const refusal = await abilityBlockRefusal(serviceRole, {
    operationId: validation.data.jobOperationId,
    employeeId: userId,
    companyId
  });
  if (refusal) {
    return data({}, await flash(request, error(null, refusal)));
  }

  const shortfall = await getRequiredScanShortfall(serviceRole, {
    companyId,
    jobOperationId: validation.data.jobOperationId,
    parentIsSerial: false,
    quantity: 0
  });
  if (shortfall.message) {
    return data({}, await flash(request, error(null, shortfall.message)));
  }

  const finishOperation = await finishJobOperation(
    { client: serviceRole, db: getDatabaseClient },
    { ...validation.data, userId, companyId }
  );

  if (finishOperation.error) {
    return data(
      {},
      await flash(
        request,
        finishOperation.status === 422
          ? error(null, finishOperation.error.message)
          : error(finishOperation.error, "Failed to finish operation")
      )
    );
  }

  throw redirect(
    readOrigin(formData) ?? path.to.authenticatedRoot,
    await flash(request, success("Operation finished successfully"))
  );
}
