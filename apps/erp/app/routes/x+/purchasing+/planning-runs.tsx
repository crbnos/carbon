// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { RecordOutlet, VStack } from "@carbon/react";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import PlanningRunsTable from "~/modules/production/ui/Planning/PlanningRunsTable";
import type { Handle } from "~/utils/handle";
import { loadListPage } from "~/utils/list-registry/load.server";
import { planningRunsList } from "~/utils/list-registry/production.server";
import { path } from "~/utils/path";

/**
 * The MRP run log, as Production lists it: one run plans what is made and
 * what is bought, so a buyer reads it here without Production's pages.
 */
export const handle: Handle = {
  appBarSubtitle: msg`Purchasing`,
  breadcrumb: msg`MRP Runs`,
  to: path.to.purchasingPlanningRuns
};

export async function loader({ request }: LoaderFunctionArgs) {
  return loadListPage(request, planningRunsList, {
    dataKey: "data",
    // a failed first page is not an empty history
    onError: {
      redirectTo: path.to.purchasingPlanning,
      message: "Failed to load MRP runs"
    }
  });
}

export default function PurchasingPlanningRunsRoute() {
  const { data, count, infinite } = useLoaderData<typeof loader>();
  return (
    <VStack spacing={0} className="h-full">
      <PlanningRunsTable
        data={data}
        count={count}
        infinite={infinite}
        runPath={path.to.purchasingPlanningRun}
      />
      <RecordOutlet />
    </VStack>
  );
}
