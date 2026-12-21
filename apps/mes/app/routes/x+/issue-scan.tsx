// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { postingGate } from "@carbon/api/postings";
import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { zfd } from "zod-form-data";
import { getDatabaseClient } from "#/services/database.server";
import { erpPosting } from "#/services/erp";
import { issueScannedItem } from "#/services/issue.server";

const issueScanValidator = z.object({
  jobOperationId: z.string().min(1),
  itemId: z.string().min(1),
  // How many scans of the item this request carries.
  pieces: zfd.numeric(z.number().int().min(1).max(1000).optional()),
  parentTrackedEntityId: zfd.text(z.string().optional())
});

/** Item stickers scanned on an operation screen: issue them to the job. */
export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  // A part sticker issues the part, a unit sticker the unit.
  const { client, userId, companyId } = await authorize(
    request,
    Permissions.all(
      postingGate("issue", "partToOperation"),
      postingGate("issue", "trackedEntitiesToOperation")
    )
  );

  const validation = await validator(issueScanValidator).validate(
    await request.formData()
  );
  if (validation.error) return validationError(validation.error);

  return issueScannedItem({ companyId, userId, client }, validation.data, {
    serviceRole: getCarbonServiceRole(),
    post: erpPosting,
    db: getDatabaseClient
  });
}
