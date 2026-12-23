// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { LoaderFunctionArgs } from "react-router";

const MAX_EVENTS = 200;

/** A job operation's production events, oldest first, for the method editor. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const limit = Number(new URL(request.url).searchParams.get("limit"));
  const { api } = await authorize(request);
  return await api.production.getProductionEvents({
    jobOperationIds: [params.operationId ?? ""],
    limit: Number.isInteger(limit)
      ? Math.min(Math.max(1, limit), MAX_EVENTS)
      : 25,
    offset: 0
  });
}
