// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { postingGate } from "@carbon/api/postings";
import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import type { ActionFunctionArgs } from "react-router";
import { erpPosting } from "#/services/erp";
import { unconsumeFromUnit } from "#/services/issue.server";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, userId, companyId } = await authorize(
    request,
    postingGate("issue", "unconsumeTrackedEntities")
  );
  return unconsumeFromUnit(
    { companyId, userId, client },
    await request.json(),
    { serviceRole: getCarbonServiceRole(), post: erpPosting }
  );
}
