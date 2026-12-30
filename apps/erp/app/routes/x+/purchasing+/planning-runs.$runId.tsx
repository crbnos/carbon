// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { useRouteDialog } from "@carbon/react";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData, useSearchParams } from "react-router";
import { PlanningRunDrawer } from "~/modules/production/ui/Planning/PlanningRunDrawer";
import { path } from "~/utils/path";
import { loadPlanningRun } from "~/utils/planning-run.server";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Purchasing.MaterialPlanning.View
  );
  return loadPlanningRun(
    request,
    api,
    params.runId,
    path.to.purchasingPlanningRuns
  );
}

export default function PurchasingPlanningRunRoute() {
  const { run, changes, actionChanges } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();
  // the list's item filter: the drawer opens searched to that item
  const [searchParams] = useSearchParams();

  return (
    <PlanningRunDrawer
      // a new run starts on All, not on the last run's filter
      key={run.id}
      run={run}
      changes={changes}
      actionChanges={actionChanges}
      initialItemId={searchParams.get("item")}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
