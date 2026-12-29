// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { IntegrationID } from "@carbon/ee";
import { getIntegrationConfigById } from "@carbon/ee";
import type { WorkflowNodeType } from "@carbon/ee/workflows";
import { FAILURE_HANDLE } from "@carbon/ee/workflows";
import {
  cn,
  IconButton,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { NodeProps } from "@xyflow/react";
import { useConnection } from "@xyflow/react";
import { memo, useEffect, useState } from "react";
import {
  LuMaximize2,
  LuMinimize2,
  LuPlay,
  LuTrash2,
  LuTriangleAlert,
  LuX
} from "react-icons/lu";
import { useWorkflowEventLabel } from "~/modules/workflows/ui/Builder/catalog";
import type { AnyNodeForm } from "~/modules/workflows/ui/Builder/config/forms/index";
import { NODE_FORMS } from "~/modules/workflows/ui/Builder/config/forms/index";
import { InlineNodeName } from "~/modules/workflows/ui/Builder/config/InlineNodeName";
import {
  useBuilderStore,
  useBuilderStoreApi,
  useBuilderStoreShallow
} from "~/modules/workflows/ui/Builder/context";
import { useDataOperationLabel } from "~/modules/workflows/ui/Builder/dataOperationLabels";
import {
  asWorkflowNode,
  canConnect
} from "~/modules/workflows/ui/Builder/graph";
import { NodeCard } from "~/modules/workflows/ui/Builder/NodeCard";
import { portsFor } from "~/modules/workflows/ui/Builder/ports";
import {
  selectHasEdgeFrom,
  selectIsConnected,
  selectNode,
  selectNodeBatchPlan,
  selectNodeIssues,
  selectTriggerCount
} from "~/modules/workflows/ui/Builder/selectors";
import { BatchBadge } from "./BatchBadge";
import { NODE_CARD_WIDTH } from "./kinds";
import { NODE_KIND_META } from "./meta";

// Every node kind renders through this one component; what differs between kinds
// is data in `NODE_KIND_META`, not code.
function WorkflowNodeCardImpl({ id, type, data, selected }: NodeProps) {
  const { t } = useLingui();
  const eventLabel = useWorkflowEventLabel();
  const operationLabel = useDataOperationLabel();
  const node = asWorkflowNode(id, type as WorkflowNodeType, data);
  const meta = NODE_KIND_META[node.type];
  // Once an app is chosen, the node wears that app's own logo instead of the
  // generic plug. An integration's card id IS the piece name (by design — see
  // packages/jobs/src/workflows/docs/workflow-integrations.md), so the settings grid's logo is reused verbatim.
  const PieceLogo =
    node.type === "integration" && node.data.piece
      ? getIntegrationConfigById(node.data.piece as IntegrationID)?.logo
      : undefined;

  const store = useBuilderStoreApi();
  const builderNode = useBuilderStore(selectNode(id));
  const isExpanded = builderNode?.expanded ?? true;

  const nodeIssues = useBuilderStoreShallow(selectNodeIssues(id));
  const batchPlan = useBuilderStore(selectNodeBatchPlan(id));

  // A node wired to nothing is a draft the user parked on the canvas, not a broken
  // step — the run can't reach it, so flagging it would only be noise. The forms
  // still show their own field errors; this governs the card's border and footer.
  const isConnected = useBuilderStore(selectIsConnected(id));
  const cardIssues = isConnected ? nodeIssues : [];

  const canChangeDefinition = useBuilderStore(
    (state) => state.canChangeDefinition
  );
  const isReadOnly = !canChangeDefinition;

  const isOwner = useBuilderStore((state) => state.isOwner);
  const openTestRun = useBuilderStore((state) => state.openTestRun);
  // A boolean, not the arrays: the answer only flips when the graph goes in or
  // out of a valid state, so this survives the per-edit issue churn.
  const hasIssues = useBuilderStore(
    (state) => state.liveIssues.length > 0 || state.issues.length > 0
  );

  // A string, not an object: the answer only changes when this card flips between
  // states, so a pointer move mid-drag does not re-render every card on the canvas.
  // `store.getState()` is safe here — nodes and edges cannot change during a drag.
  const connectionState = useConnection((connection) => {
    if (!connection.inProgress) return "idle" as const;
    if (connection.fromNode.id === id) return "source" as const;
    const { nodes, edges } = store.getState();
    return canConnect(nodes, edges, {
      source: connection.fromNode.id,
      sourceHandle: connection.fromHandle.id ?? null,
      target: id
    })
      ? ("compatible" as const)
      : ("incompatible" as const);
  });

  const renameNode = useBuilderStore((state) => state.renameNode);
  const setNodeExpanded = useBuilderStore((state) => state.setNodeExpanded);
  const triggerCount = useBuilderStore(selectTriggerCount);
  const hasFailureEdge = useBuilderStore(selectHasEdgeFrom(id, FAILURE_HANDLE));

  // Two-click delete instead of a confirm dialog: the first click arms the
  // button, the second removes. Disarms itself so a stray click never lingers.
  const [armed, setArmed] = useState(false);
  const removeNode = useBuilderStore((state) => state.removeNode);

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(timer);
  }, [armed]);

  const catalogId = meta.catalogId?.(node);
  // Through the resolver, not `WORKFLOW_LABELS` directly: a custom-field trigger has no
  // shipped label and would otherwise render its raw id on the card.
  const label = catalogId ? eventLabel(catalogId, catalogId) : undefined;

  const summary = label ?? meta.summary?.(node, { operation: operationLabel });

  const ports = portsFor(node, t);

  // Failure-path affordance: action and lookup have a "failure" handle; warn
  // when nothing is wired to it (card-level only, not a WorkflowIssue).
  const hasFailureHandle = ports.some((p) => p.id === FAILURE_HANDLE);

  // The one narrowing site: the registry is keyed by kind but dispatched from a value.
  const Form = NODE_FORMS[node.type] as AnyNodeForm;

  const canDelete = node.type !== "trigger" || triggerCount > 1;

  const titleSlot = builderNode ? (
    <InlineNodeName
      name={builderNode.name}
      isReadOnly={isReadOnly}
      // Read lazily: only the node being renamed needs the other names, and
      // subscribing to `nodes` here would re-render every card on every drag frame.
      isTaken={(slug) =>
        store.getState().nodes.some((n) => n.id !== id && n.name === slug)
      }
      onCommit={(name) => renameNode(id, name)}
    />
  ) : (
    <span className="truncate text-xs font-semibold">
      {label ?? meta.title?.(node) ?? meta.defaultTitle}
    </span>
  );

  const batchSlot =
    batchPlan?.kind === "repeats" && node.type === "action" ? (
      <BatchBadge action={node.data.action} input={batchPlan.input} />
    ) : null;

  // Running a workflow doesn't modify its definition, so read-only must not hide this.
  const testSlot =
    node.type === "trigger" && isOwner ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <IconButton
            aria-label={t`Test run`}
            icon={<LuPlay />}
            variant="ghost"
            size="sm"
            isDisabled={hasIssues}
            onClick={(e) => {
              e.stopPropagation();
              openTestRun(id);
            }}
          />
        </TooltipTrigger>
        <TooltipContent side="top">
          {hasIssues
            ? t`Fix the problems with this workflow before testing it`
            : t`Test runs are saved to the run history, marked as tests.`}
        </TooltipContent>
      </Tooltip>
    ) : null;

  const actionsSlot =
    builderNode && (!isReadOnly || batchSlot || testSlot) ? (
      <div className="nodrag nopan flex shrink-0 items-center gap-0.5">
        {testSlot}
        {batchSlot}
        {!isReadOnly && (
          <IconButton
            aria-label={isExpanded ? t`Collapse` : t`Expand`}
            icon={isExpanded ? <LuMinimize2 /> : <LuMaximize2 />}
            variant="ghost"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              setNodeExpanded(id, !isExpanded);
            }}
          />
        )}
        {!isReadOnly && canDelete && (
          <IconButton
            aria-label={armed ? t`Confirm delete` : t`Delete step`}
            icon={armed ? <LuTrash2 /> : <LuX />}
            variant="ghost"
            size="sm"
            className={cn(armed && "text-destructive hover:text-destructive")}
            onClick={(e) => {
              e.stopPropagation();
              if (armed) removeNode(id);
              else setArmed(true);
            }}
            onBlur={() => setArmed(false)}
          />
        )}
      </div>
    ) : undefined;

  return (
    <>
      <NodeCard
        nodeId={id}
        title={titleSlot}
        description={meta.description}
        summary={summary}
        icon={
          PieceLogo ? (
            // Brand marks are drawn for white, not for the primary-colored chip
            // behind Carbon's own glyphs; the tile exactly overlays the chip.
            <span className="flex size-6 items-center justify-center rounded-md bg-white">
              <PieceLogo className="size-4" />
            </span>
          ) : (
            <meta.Icon className="size-3.5" />
          )
        }
        ports={ports}
        hasTarget={meta.hasTarget}
        issues={cardIssues.map((issue) => issue.message)}
        isSelected={!!selected}
        connectionState={connectionState}
        isExpanded={isExpanded}
        width={NODE_CARD_WIDTH[node.type]}
        actions={actionsSlot}
      >
        {builderNode && (
          <div className="space-y-3">
            <Form
              key={id}
              node={builderNode}
              issues={nodeIssues}
              isReadOnly={isReadOnly}
            />
          </div>
        )}
        {hasFailureHandle && !hasFailureEdge && (
          <p className="mt-1 flex items-center gap-1 text-[0.65625rem] text-amber-600 dark:text-amber-400">
            <LuTriangleAlert className="size-3 shrink-0" />
            <Trans>
              No failure path — the run stops here and is marked failed
            </Trans>
          </p>
        )}
      </NodeCard>
    </>
  );
}

export const WorkflowNodeCard = memo(WorkflowNodeCardImpl);
