// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { LoaderFunctionArgs } from "react-router";
import { methodApiInvalid, methodApiResponse } from "~/utils/method-api.server";

/** GET ?from= — the diff from an older released version to this one, by lineage. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const from = new URL(request.url).searchParams.get("from");
  if (!from) return methodApiInvalid("Name the older version in ?from=");
  const { api } = await authorize(request);
  return methodApiResponse(
    await api.items.diffMethodVersions({
      fromMakeMethodId: from,
      toMakeMethodId: params.id ?? ""
    })
  );
}
