// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { requireFeature } from "@carbon/ee/plan.server";
import {
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  useViewport
} from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData, useNavigate } from "react-router";
import { collectEntityRefs } from "~/modules/workflows/ui/Runs/entityRefs";
import { WorkflowRunDetail } from "~/modules/workflows/ui/Runs/WorkflowRunDetail";
import {
  getWorkflowRun,
  getWorkflowRunChain,
  getWorkflowRunRecordNames,
  getWorkflowRunSteps
} from "~/modules/workflows/workflows.service";
import { MAX_RUN_STEPS } from "~/modules/workflows/workflows.utils";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Workflows.Runs.View
  );
  await requireFeature({
    request,
    companyId,
    feature: "WORKFLOWS",
    redirectTo: path.to.workflows
  });

  const { runId } = params;
  if (!runId) throw new Error("runId is not found");

  // One row past the cap tells us it truncated without a second COUNT query.
  const [runResult, stepsResult] = await Promise.all([
    getWorkflowRun(client, runId, companyId),
    getWorkflowRunSteps(client, runId, companyId)
  ]);
  const run = runResult.data;
  if (!run) throw new Error("Run not found");

  const allSteps = stepsResult.data ?? [];
  const truncated = allSteps.length > MAX_RUN_STEPS;
  const steps = truncated ? allSteps.slice(0, MAX_RUN_STEPS) : allSteps;

  const refs = collectEntityRefs([
    ...steps.map((s) => s.input),
    ...steps.map((s) => s.output)
  ]);
  if (run.triggerTable && run.triggerRecordId) {
    refs.push({ table: run.triggerTable, id: run.triggerRecordId });
  }
  const recordNames = await getWorkflowRunRecordNames(client, companyId, refs);

  let chain = null;
  if (run.rootRunId) {
    const chainResult = await getWorkflowRunChain(
      client,
      run.rootRunId,
      companyId
    );
    chain = chainResult.data ?? null;
  }

  return { run, steps, chain, recordNames, truncated };
}

export default function WorkflowRunDetailRoute() {
  const { run, steps, chain, recordNames, truncated } =
    useLoaderData<typeof loader>();
  const navigate = useNavigate();
  const { isPhone } = useViewport();
  return (
    <Drawer
      open
      onOpenChange={(open) => {
        if (!open) navigate(path.to.workflowRuns);
      }}
    >
      <DrawerContent
        size="xl"
        // Phones: no focus ring on the first link when the sheet opens.
        onOpenAutoFocus={(e) => {
          if (isPhone) e.preventDefault();
        }}
      >
        <DrawerHeader>
          <DrawerTitle>
            <Trans>Run Details</Trans>
          </DrawerTitle>
        </DrawerHeader>
        <DrawerBody className="p-0 max-md:p-0">
          <WorkflowRunDetail
            run={run}
            steps={steps}
            chain={chain}
            recordNames={recordNames}
            truncated={truncated}
          />
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}
