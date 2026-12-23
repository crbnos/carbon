// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData, useSearchParams } from "react-router";
import { PlanningRunDrawer } from "~/modules/production/ui/Planning/PlanningRunDrawer";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Production.MaterialPlanning.View
  );

  const { runId } = params;
  if (!runId) throw notFound("runId not found");

  const [run, changes] = await Promise.all([
    api.production.getPlanningRun({ planningRunId: runId }),
    api.production.getPlanningRunChanges({ planningRunId: runId })
  ]);
  if (run.error || !run.data) {
    throw redirect(
      path.to.planningRuns,
      await flash(request, error(run.error, "Failed to get the MRP run"))
    );
  }
  // a run without its changes would read as "changed nothing"
  if (changes.error) {
    throw redirect(
      path.to.planningRuns,
      await flash(
        request,
        error(changes.error, "Failed to get the MRP run's changes")
      )
    );
  }

  return { run: run.data, changes: changes.data ?? [] };
}

export default function PlanningRunRoute() {
  const { run, changes } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();
  // the list's item filter: the drawer opens searched to that item
  const [searchParams] = useSearchParams();

  return (
    <PlanningRunDrawer
      // a new run starts on All, not on the last run's filter
      key={run.id}
      run={run}
      changes={changes}
      initialItemId={searchParams.get("item")}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
