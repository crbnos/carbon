// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { postingGate } from "@carbon/api/postings";
import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { holdsGate } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import { productionEventAction } from "#/services/production-event.server";
import { assignSerialNumberOnFirstTouch } from "#/services/serial-number.server";
import { path, requestReferrer } from "#/utils/path";

export async function action(args: ActionFunctionArgs) {
  const result = await startOrEnd(args);
  // A press before the page hydrates submits the start/stop form as a full
  // page POST, which would leave the operator on this resource route with a
  // bare JSON body. Send them back to the page they came from, keeping the
  // flash cookie, so the outcome shows as a toast there.
  if (args.request.headers.get("Sec-Fetch-Mode") === "navigate") {
    const headers =
      result instanceof Response ? result.headers : result.init?.headers;
    throw redirect(requestReferrer(args.request) ?? path.to.authenticatedRoot, {
      headers
    });
  }
  return result;
}

async function startOrEnd({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const formData = await request.formData();
  // A Start or End writes past RLS: Create to start, Edit to end (anything else ends, and the form refuses it).
  const { client, companyId, userId, permissions } = await authorize(
    request,
    postingGate(
      "operation-timer",
      formData.get("action") === "Start" ? "Start" : "End"
    )
  );
  return productionEventAction(
    {
      client,
      serviceRole: getCarbonServiceRole(),
      db: getDatabaseClient,
      // Priorities Edit starts out of the next-job order; not a page gate.
      permitted: (gate) => holdsGate(permissions, gate, companyId),
      numberUnit: assignSerialNumberOnFirstTouch
    },
    { request, formData, companyId, userId }
  );
}
