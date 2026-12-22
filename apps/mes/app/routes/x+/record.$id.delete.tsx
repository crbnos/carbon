// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { jobStepRecordPermission } from "@carbon/api/postings";
import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { deleteOperatorStepRecord } from "@carbon/lib/production/step-record";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { getDatabaseClient } from "#/services/database.server";

export async function action({ params, request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId } = await authorize(
    request,
    jobStepRecordPermission
  );
  const { id } = params;

  if (!id) {
    throw notFound("Attribute ID is required");
  }

  // A result step's results go with its record, in one transaction.
  const deleted = await deleteOperatorStepRecord(
    { serviceRole: getCarbonServiceRole(), db: getDatabaseClient },
    { id, companyId, userId }
  );
  if (!deleted.ok) {
    return data(
      { success: false },
      await flash(request, error(deleted.cause ?? null, deleted.message))
    );
  }

  return data(
    { success: true },
    await flash(request, success("Step deleted successfully"))
  );
}
