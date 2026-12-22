// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import type { LoaderFunctionArgs } from "react-router";

export async function loader({ request }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Quality.Gauges.View);

  const [gauges, gaugeTypes] = await Promise.all([
    api.quality.getGaugesList({}),
    api.quality.getGaugeTypesList({})
  ]);

  return { gauges: gauges.data ?? [], gaugeTypes: gaugeTypes.data ?? [] };
}
