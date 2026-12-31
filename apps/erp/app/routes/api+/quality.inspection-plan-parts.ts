// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { cachedClientLoader } from "@carbon/query/cache";
import type { LoaderFunctionArgs } from "react-router";

/** The parts that have an inspection plan: the Copy From window's Part list. */
export async function loader({ request }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Quality.InspectionPlans.View
  );

  return await api.quality.getInspectionPlanPartsList({});
}

export const clientLoader = cachedClientLoader<typeof loader>();
