// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { ActionFunctionArgs } from "react-router";
import { methodChangeApproveValidator } from "~/modules/items/items.models";
import { methodApiInvalid, methodApiResponse } from "~/utils/method-api.server";

/**
 * POST `{ requestIds, rows?, resolutions?, targetMakeMethodId? | newVersion? }` — merge requests of one
 * item, oldest first. A conflict returns that request to its author and stops,
 * unless `resolutions` picks the current or the request's value for each one.
 */
export async function action({ request }: ActionFunctionArgs) {
  const body = methodChangeApproveValidator.safeParse(
    await request.json().catch(() => ({}))
  );
  if (!body.success) {
    return methodApiInvalid("Invalid approval", body.error.issues);
  }
  const { api } = await authorize(request);
  return methodApiResponse(await api.items.approveMethodChanges(body.data));
}
