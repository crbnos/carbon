// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { LoaderFunctionArgs } from "react-router";
import { methodApiResponse } from "~/utils/method-api.server";

/** GET — one change request with its changes and whether you may approve it. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request);
  return methodApiResponse(
    await api.items.getMethodChangeRequest({
      requestId: params.requestId ?? ""
    })
  );
}
