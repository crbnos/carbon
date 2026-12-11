// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn, Tooltip, TooltipContent, TooltipTrigger } from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import {
  Handle,
  type NodeProps,
  type NodeTypes,
  Position
} from "@xyflow/react";
import { type KeyboardEvent, memo, type ReactNode } from "react";
import { LuNetwork, LuTriangleAlert, LuTruck } from "react-icons/lu";
import { OperationTypeIcon, ProcedureStepTypeIcon } from "~/components/Icons";
import type { FlowOperation } from "./flow-input";
import type { FlowNode } from "./flow-layout";
import type { FlowWarningCode } from "./flow-warnings";
import { useSelection } from "./selection";
import { useLabels } from "./state/hooks";
import type { RowKey } from "./state/model";

/** A box's width; `MethodFlow` spaces the columns by it. */
export const BOX_WIDTH = 260;

export type FlowNodeData<K extends FlowNode["kind"] = FlowNode["kind"]> = {
  node: Extract<FlowNode, { kind: K }>;
  warnings: FlowWarningCode[];
  onSelect: (key: RowKey) => void;
  onOpenChild: (childMethodId: string) => void;
};

const nodeData = <K extends FlowNode["kind"]>(props: NodeProps) =>
  props.data as unknown as FlowNodeData<K>;

const hidden = "!h-1 !w-1 !min-w-0 !border-0 !bg-transparent";

/** Left in, right out; returns come in from below, rejects leave from the top. */
function OperationHandles() {
  return (
    <>
      <Handle type="target" position={Position.Left} className={hidden} />
      <Handle type="source" position={Position.Right} className={hidden} />
      <Handle
        id="below"
        type="target"
        position={Position.Bottom}
        className={hidden}
      />
      <Handle
        id="down"
        type="source"
        position={Position.Bottom}
        className={hidden}
      />
      <Handle
        id="up"
        type="source"
        position={Position.Top}
        className={hidden}
      />
    </>
  );
}

function Side({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-start gap-2 px-3 py-1.5">
      <span className="w-14 shrink-0 text-[0.625rem] font-medium uppercase leading-5 tracking-wide text-muted-foreground">
        {label}
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-xs leading-5">
        {children}
      </div>
    </div>
  );
}

function Chip({
  children,
  onClick,
  title
}: {
  children: ReactNode;
  onClick?: () => void;
  title?: string;
}) {
  const className =
    "nodrag inline-flex max-w-full items-center gap-1 truncate rounded border border-border bg-muted/50 px-1.5 text-xs leading-5";
  return onClick ? (
    <button
      type="button"
      title={title}
      className={cn(className, "hover:bg-accent")}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
    >
      {children}
    </button>
  ) : (
    <span title={title} className={className}>
      {children}
    </span>
  );
}

/** Each step type once, with how many and the first of them to select. */
function stepTypes(operation: FlowOperation) {
  const types = new Map<
    FlowOperation["steps"][number]["type"],
    { count: number; first: RowKey }
  >();
  for (const step of operation.steps) {
    const entry = types.get(step.type);
    if (entry) entry.count += 1;
    else types.set(step.type, { count: 1, first: step.key });
  }
  return [...types];
}

/** One sentence for each warning, in the user's language. */
function useWarningText(): (code: FlowWarningCode) => string {
  const { t } = useLingui();
  return (code) => {
    switch (code) {
      case "unreachable-correction":
        return t`No step result leads to this correction.`;
      case "unlimited-reinspect":
        return t`This correction re-inspects with no attempt limit.`;
      case "no-work-center":
        return t`This operation has no work center.`;
      case "no-supplier-process":
        return t`This operation has no supplier process.`;
      case "part-no-operation":
        return t`No operation issues this part.`;
      case "no-continuing-result":
        return t`No result of this step continues the routing.`;
    }
  };
}

function WarningMark({ codes }: { codes: FlowWarningCode[] }) {
  const { t } = useLingui();
  const textOf = useWarningText();
  if (codes.length === 0) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={t`Warnings`}
          className="nodrag inline-flex shrink-0 text-muted-foreground"
        >
          <LuTriangleAlert className="size-3.5" />
        </span>
      </TooltipTrigger>
      <TooltipContent>
        <ul className="flex flex-col gap-1">
          {codes.map((code) => (
            <li key={code}>{textOf(code)}</li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  );
}

/** The draft's change to an operation, as the list marks it. */
function ChangeMark({
  ghost,
  change
}: {
  ghost: boolean;
  change: FlowOperation["change"];
}) {
  const mark = ghost
    ? { tone: "text-red-600", label: <Trans>Deleted</Trans> }
    : change.isNew
      ? { tone: "text-emerald-600", label: <Trans>New</Trans> }
      : change.moved
        ? { tone: "text-amber-600", label: <Trans>Moved</Trans> }
        : change.edited
          ? { tone: "text-blue-600", label: <Trans>Edited</Trans> }
          : null;
  if (!mark) return null;
  return (
    <span
      className={cn(
        "flex shrink-0 items-center gap-1 text-[0.6875rem] font-medium",
        mark.tone
      )}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {mark.label}
    </span>
  );
}

const MAX_PARTS = 4;

function OperationNodeImpl(props: NodeProps) {
  const { node, warnings, onSelect, onOpenChild } =
    nodeData<"operation">(props);
  const { t } = useLingui();
  const labels = useLabels();
  const { selected } = useSelection();
  const op = node.operation;
  const isOutside = op.operationType === "Outside Processing";
  const where = isOutside
    ? op.operationSupplierProcessId
      ? labels.supplierProcesses[op.operationSupplierProcessId]
      : null
    : op.workCenterId
      ? labels.workCenters[op.workCenterId]
      : null;
  const shownParts = op.parts.slice(0, MAX_PARTS);
  const moreParts = op.parts.length - shownParts.length;
  const number = op.number;

  return (
    <>
      <OperationHandles />
      <div
        // A deleted operation is shown where it was, but has no row to select.
        {...(node.ghost
          ? {}
          : {
              role: "button",
              tabIndex: 0,
              // A click on the box reaches `onNodeClick` on the canvas.
              onKeyDown: (event: KeyboardEvent) => {
                if (event.key === "Enter") onSelect(op.key);
              }
            })}
        style={{ width: BOX_WIDTH }}
        className={cn(
          "rounded-lg border bg-card text-left shadow-sm",
          !node.ghost && "transition-shadow hover:shadow-md",
          node.ghost
            ? "border-dashed border-red-600/60 opacity-60"
            : node.rework
              ? "border-dashed border-muted-foreground/60"
              : "border-border",
          !node.ghost && selected.has(op.key) && "ring-2 ring-primary"
        )}
      >
        <div className="flex items-center gap-2 border-b border-border px-3 py-2">
          <span className="shrink-0 rounded bg-muted px-1.5 text-xs font-medium tabular-nums leading-5">
            <Trans>Op {number}</Trans>
          </span>
          <OperationTypeIcon
            type={op.operationType}
            className="size-4 shrink-0 text-muted-foreground"
          />
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-sm font-medium",
              node.ghost && "line-through"
            )}
          >
            {op.description || t`Untitled operation`}
          </span>
          <ChangeMark ghost={node.ghost} change={op.change} />
          <WarningMark codes={warnings} />
        </div>
        {(op.steps.length > 0 ||
          op.parameterCount > 0 ||
          op.procedureId !== null) && (
          <Side label={<Trans>Controls</Trans>}>
            {stepTypes(op).map(([type, { count, first }]) => (
              <Chip key={type} title={type} onClick={() => onSelect(first)}>
                <ProcedureStepTypeIcon type={type} className="size-3" />
                {count}
              </Chip>
            ))}
            {op.parameterCount > 0 && (
              <Chip>
                <Plural
                  value={op.parameterCount}
                  one="# parameter"
                  other="# parameters"
                />
              </Chip>
            )}
            {op.procedureId && labels.procedures[op.procedureId] && (
              <Chip>{labels.procedures[op.procedureId]}</Chip>
            )}
          </Side>
        )}
        {op.parts.length > 0 && (
          <Side label={<Trans>Parts</Trans>}>
            {shownParts.map((part) => (
              <Chip key={part.key} title={labels.items[part.itemId]?.name}>
                <span className="truncate">
                  {labels.items[part.itemId]?.readableIdWithRevision ??
                    part.itemId}
                </span>
                <span className="text-muted-foreground">×{part.quantity}</span>
                {part.childMethodId && (
                  <button
                    type="button"
                    className="nodrag text-primary hover:underline"
                    aria-label={t`Open flow`}
                    title={t`Open flow`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpenChild(part.childMethodId!);
                    }}
                  >
                    <LuNetwork className="size-3" />
                  </button>
                )}
              </Chip>
            ))}
            {moreParts > 0 && (
              <span className="text-muted-foreground">
                <Trans>+{moreParts} more</Trans>
              </span>
            )}
          </Side>
        )}
        <div className="border-t border-border">
          <Side
            label={isOutside ? <Trans>Supplier</Trans> : <Trans>Where</Trans>}
          >
            {isOutside && <LuTruck className="size-3 text-muted-foreground" />}
            <span className={cn("truncate", !where && "text-muted-foreground")}>
              {where ??
                (isOutside ? t`No supplier process` : t`No work center`)}
            </span>
            {op.toolCount > 0 && (
              <Chip>
                <Plural value={op.toolCount} one="# tool" other="# tools" />
              </Chip>
            )}
          </Side>
        </div>
        {op.processId && labels.processes[op.processId] && (
          <div className="truncate border-t border-border px-3 py-1 text-[0.6875rem] text-muted-foreground">
            {labels.processes[op.processId]}
          </div>
        )}
      </div>
    </>
  );
}

function CorrectionOperationNodeImpl(props: NodeProps) {
  const { node } = nodeData<"correction-operation">(props);
  const { t } = useLingui();
  const labels = useLabels();
  const op = node.operation;
  const where = op.workCenterId ? labels.workCenters[op.workCenterId] : null;
  const steps = op.steps.length;
  return (
    <>
      <Handle type="target" position={Position.Left} className={hidden} />
      <Handle type="source" position={Position.Right} className={hidden} />
      <div
        style={{ width: BOX_WIDTH }}
        className="rounded-lg border border-dashed border-muted-foreground/60 bg-card/80 px-3 py-2 shadow-sm"
      >
        <div className="flex items-center gap-2">
          <OperationTypeIcon
            type={op.operationType}
            className="size-4 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 truncate text-sm font-medium">
            {op.description || t`Untitled operation`}
          </span>
        </div>
        <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate">{where ?? t`No work center`}</span>
          {steps > 0 && (
            <span className="shrink-0">
              <Plural value={steps} one="# step" other="# steps" />
            </span>
          )}
        </div>
      </div>
    </>
  );
}

function DecisionNodeImpl(props: NodeProps) {
  const { node, warnings, onSelect } = nodeData<"decision">(props);
  return (
    <>
      <Handle type="target" position={Position.Left} className={hidden} />
      <Handle type="source" position={Position.Right} className={hidden} />
      <Handle
        id="down"
        type="source"
        position={Position.Bottom}
        className={hidden}
      />
      <button
        type="button"
        onClick={() => onSelect(node.stepKey)}
        title={node.stepName}
        className="nodrag grid size-9 rotate-45 place-items-center rounded-sm border-2 border-foreground/70 bg-card hover:bg-accent"
      >
        <span className="-rotate-45 text-xs font-semibold">?</span>
      </button>
      <span className="absolute left-1/2 top-full mt-2 flex w-28 -translate-x-1/2 items-center justify-center gap-1 text-[0.6875rem] text-muted-foreground">
        <span className="truncate">{node.stepName}</span>
        <WarningMark codes={warnings} />
      </span>
    </>
  );
}

function JoinNodeImpl() {
  return (
    <>
      <Handle type="target" position={Position.Left} className={hidden} />
      <Handle type="source" position={Position.Right} className={hidden} />
      <div className="grid size-5 place-items-center rounded-full border border-foreground/50 bg-card text-[0.625rem] font-semibold">
        &amp;
      </div>
    </>
  );
}

function EndNodeImpl(props: NodeProps) {
  const { node } = nodeData<"end">(props);
  return (
    <>
      <Handle type="target" position={Position.Left} className={hidden} />
      <Handle
        id="below"
        type="target"
        position={Position.Bottom}
        className={hidden}
      />
      <div
        className={cn(
          "whitespace-nowrap rounded-full border bg-card px-3 py-1 text-xs font-medium",
          node.end === "done"
            ? "border-foreground/50"
            : "border-dotted border-muted-foreground"
        )}
      >
        {node.end === "done" ? (
          <Trans>Done</Trans>
        ) : node.end === "scrap-or-issue" ? (
          <Trans>Scrap or quality issue</Trans>
        ) : (
          <Trans>Rework (chosen on the floor) or scrap</Trans>
        )}
      </div>
    </>
  );
}

function LaneNodeImpl(props: NodeProps) {
  const { node, warnings } = nodeData<"lane">(props);
  const label = node.label;
  const reason = "rework" in label ? label.rework : "";
  return (
    <div className="flex items-center gap-1.5 whitespace-nowrap text-xs font-medium text-muted-foreground">
      {"correction" in label ? (
        label.correction
      ) : (
        <Trans>Rework: {reason}</Trans>
      )}
      <WarningMark codes={warnings} />
    </div>
  );
}

export const methodFlowNodeTypes: NodeTypes = {
  operation: memo(OperationNodeImpl),
  "correction-operation": memo(CorrectionOperationNodeImpl),
  decision: memo(DecisionNodeImpl),
  join: memo(JoinNodeImpl),
  end: memo(EndNodeImpl),
  lane: memo(LaneNodeImpl)
};
