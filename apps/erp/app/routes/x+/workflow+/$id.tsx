// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { requireFeature } from "@carbon/ee/plan.server";
import { readWorkflowVersion } from "@carbon/ee/workflows";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  useDisclosure,
  VStack
} from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { deferRootActionPost } from "@carbon/utils/revalidate";
import { msg } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ReactFlowProvider } from "@xyflow/react";
import XYFlowStyle from "@xyflow/react/dist/style.css?url";
import { LuTriangleAlert } from "react-icons/lu";
import type {
  LinksFunction,
  LoaderFunctionArgs,
  MetaFunction,
  ShouldRevalidateFunctionArgs
} from "react-router";
import { useLoaderData } from "react-router";
import { usePermissions } from "~/hooks";
import { Autosave } from "~/modules/workflows/ui/Builder/Autosave";
import { BuilderHeader } from "~/modules/workflows/ui/Builder/BuilderHeader";
import { WorkflowBuilderProvider } from "~/modules/workflows/ui/Builder/context";
import WorkflowEdgeStyle from "~/modules/workflows/ui/Builder/edges/workflow-edge.css?url";
import { toReactFlow } from "~/modules/workflows/ui/Builder/graph";
import { IssuesPanel } from "~/modules/workflows/ui/Builder/IssuesPanel";
import { LiveValidation } from "~/modules/workflows/ui/Builder/LiveValidation";
import { TestRunDialog } from "~/modules/workflows/ui/Builder/TestRun/TestRunDialog";
import { WorkflowBuilder } from "~/modules/workflows/ui/Builder/WorkflowBuilder";
import WorkflowLockModal from "~/modules/workflows/ui/WorkflowLockModal";
import { workflowCanvasStateSchema } from "~/modules/workflows/workflows.models";
import {
  getWorkflow,
  getWorkflowVersion,
  getWorkflowVersions
} from "~/modules/workflows/workflows.service";
import type { Handle } from "~/utils/handle";
import { detailBreadcrumb } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

export const links: LinksFunction = () => [
  { rel: "stylesheet", href: XYFlowStyle },
  { rel: "stylesheet", href: WorkflowEdgeStyle }
];

export const handle: Handle = {
  breadcrumb: detailBreadcrumb(
    { breadcrumb: msg`Workflows`, to: path.to.workflows },
    (data) => data?.workflow?.name
  )
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.workflow?.name, "Workflow");

/**
 * No builder write may revalidate the loader: a save would re-seed the canvas
 * mid-edit and lose the selection, a canvas or positions write would snap the
 * viewport back.
 */
export const shouldRevalidate = deferRootActionPost(
  ({ formAction }: ShouldRevalidateFunctionArgs) =>
    !formAction?.includes("/save") &&
    !formAction?.includes("/canvas") &&
    !formAction?.includes("/positions")
);

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Workflows.Workflows.View
  );
  await requireFeature({
    request,
    companyId,
    feature: "WORKFLOWS",
    redirectTo: path.to.workflows
  });

  const { id } = params;
  if (!id) throw new Error("id is not found");

  const found = await getWorkflow(client, id, companyId);
  if (found.error || !found.data) throw redirect(path.to.workflows);
  const workflow = found.data;

  const stored = workflowCanvasStateSchema.safeParse(workflow.canvasState);
  const canvasState = stored.success ? stored.data : null;

  const versions = await getWorkflowVersions(client, id, companyId);
  const all = versions.data ?? [];

  const requested = new URL(request.url).searchParams.get("version");
  // Ranked by `versionNumber`, which is what "latest" MEANS here and is never null.
  // Sorting on `updatedAt` alone read a never-edited version as epoch 0, so creating
  // a new version left the builder still showing the older one that happened to have
  // been edited — and a test run then posted that stale id.
  const mostRecent = [...all].sort(
    (a, b) => (b.versionNumber ?? 0) - (a.versionNumber ?? 0)
  )[0];
  const versionId =
    (requested && all.some((version) => version.id === requested)
      ? requested
      : null) ??
    mostRecent?.id ??
    null;

  if (!versionId) {
    return {
      workflow,
      userId,
      canvasState,
      versions: all,
      versionId: null,
      definition: null,
      failure: "no-versions" as const,
      message: "This workflow has no versions.",
      isVersionLocked: true
    };
  }

  const version = await getWorkflowVersion(client, versionId, companyId);
  if (version.error || !version.data) throw redirect(path.to.workflows);

  // `readWorkflowVersion` is the only legal read path. On failure the canvas must
  // not mount — a blank canvas would let an autosave overwrite a definition
  // nobody could see.
  const read = readWorkflowVersion(version.data);
  if (!read.ok) {
    return {
      workflow,
      userId,
      canvasState,
      versions: all,
      versionId,
      definition: null,
      failure: read.failure,
      message: read.message,
      isVersionLocked: true
    };
  }

  return {
    workflow,
    userId,
    canvasState,
    versions: all,
    versionId,
    definition: read.definition,
    failure: null,
    message: null,
    isVersionLocked: versionId === workflow.publishedVersionId
  };
}

export default function WorkflowBuilderRoute() {
  const permissions = usePermissions();
  const issuesDisclosure = useDisclosure();
  const {
    workflow,
    userId,
    canvasState,
    versions,
    versionId,
    definition,
    message,
    isVersionLocked
  } = useLoaderData<typeof loader>();

  // Two reasons, two behaviours: a locked version still allows dragging to tidy the
  // layout, a missing permission does not.
  const canEdit = permissions.has(Permissions.Workflows.Workflows.Edit);
  const isOwner = workflow.ownerId === userId;

  if (!definition || !versionId) {
    return (
      <VStack spacing={4} className="p-8">
        <Alert variant="destructive">
          <LuTriangleAlert />
          <AlertTitle>
            <Trans>This version cannot be opened</Trans>
          </AlertTitle>
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      </VStack>
    );
  }

  const { nodes, edges } = toReactFlow(definition);

  return (
    <ReactFlowProvider>
      <WorkflowBuilderProvider
        key={`${versionId}:${isVersionLocked}:${canEdit}:${isOwner}`}
        nodes={nodes}
        edges={edges}
        isVersionLocked={isVersionLocked}
        canEdit={canEdit}
        isOwner={isOwner}
      >
        <div className="flex h-[calc(100dvh-var(--topbar-height)-var(--content-inset))] w-full flex-col">
          <BuilderHeader
            workflow={workflow}
            versions={versions}
            versionId={versionId}
            onIssues={issuesDisclosure.onOpen}
          />
          {isVersionLocked &&
            permissions.has(Permissions.Workflows.Workflows.Create) && (
              <WorkflowLockModal
                workflowId={workflow.id}
                versionId={versionId}
              />
            )}
          <div className="relative flex flex-1 overflow-hidden">
            <WorkflowBuilder
              workflowId={workflow.id}
              canvasState={canvasState}
              canPersistCanvasState={permissions.has(
                Permissions.Workflows.Workflows.Edit
              )}
            />
            {issuesDisclosure.isOpen && (
              <IssuesPanel onDismiss={issuesDisclosure.onClose} />
            )}
          </div>
          <Autosave workflowId={workflow.id} versionId={versionId} />
          <LiveValidation />
          <TestRunDialog workflowId={workflow.id} versionId={versionId} />
        </div>
      </WorkflowBuilderProvider>
    </ReactFlowProvider>
  );
}
