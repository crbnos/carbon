// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { recordOperatorActivity } from "@carbon/lib/production/timer";
import type { ActionFunctionArgs } from "react-router";
import { getDatabaseClient } from "#/services/database.server";

/** The operator touched a screen while their timer ran (`useIdleTimerCheck`). */
export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId } = await authorize(request, {});
  await recordOperatorActivity(
    { db: getDatabaseClient },
    { companyId, employeeId: userId }
  );
  return new Response(null, { status: 204 });
}
