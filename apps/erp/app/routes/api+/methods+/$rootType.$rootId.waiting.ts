// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { LoaderFunctionArgs } from "react-router";
import { methodChangeRequestRootValidator } from "~/modules/items/items.models";
import { methodApiInvalid, methodApiResponse } from "~/utils/method-api.server";

/**
 * GET — the method with the caller's own waiting requests in place, or with
 * those `?request=<id>` builds on; null when it is the saved method.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const root = methodChangeRequestRootValidator.safeParse({
    type: params.rootType,
    id: params.rootId
  });
  if (!root.success) return methodApiInvalid("Unknown method type");
  const { api } = await authorize(request);
  return methodApiResponse(
    await api.items.getWaitingMethod({
      root: root.data,
      requestId: new URL(request.url).searchParams.get("request") ?? undefined
    })
  );
}
