// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { ActionFunctionArgs } from "react-router";

/** POST: the trial becomes the item's draft. The editor stays on it. */
export async function action({ request, params }: ActionFunctionArgs) {
  const { api } = await authorize(request);
  return api.items.promoteMethodTrial({ id: params.id ?? "" });
}
