// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { LoaderFunctionArgs } from "react-router";

/** GET — the item's release requests, newest first: `{ success: true, data }` or `{ success: false, message }`. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request);
  const result = await api.items.getMethodReleaseRequests({
    itemId: params.itemId ?? ""
  });
  if (result.error) {
    return Response.json(
      { success: false, message: result.error.message },
      { status: result.error.status }
    );
  }
  return Response.json({ success: true, data: result.data });
}
