// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  cn,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useViewport
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import {
  Handle,
  type NodeProps,
  type NodeTypes,
  Position
} from "@xyflow/react";
import {
  type KeyboardEvent,
  memo,
  type ReactElement,
  type ReactNode
} from "react";
import {
  LuArrowDownToLine,
  LuFactory,
  LuMinus,
  LuNetwork,
  LuRotateCcw,
  LuScanLine,
  LuTriangleAlert,
  LuTruck
} from "react-icons/lu";
import { OperationTypeIcon, ProcedureStepTypeIcon } from "~/components/Icons";
import type { FlowOperation, FlowPart } from "./flow-input";
import type { FlowNode } from "./flow-layout";
import type { FlowWarningCode } from "./flow-warnings";
import { useFlowEdgeLabel } from "./MethodFlowEdges";
import { useSelection } from "./selection";
import { useLabels } from "./state/hooks";
import type { RowKey } from "./state/model";
import { useConsumptionLabel } from "./useConsumptionLabel";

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

/**
 * Where an arrow back from a later correction rises into an operation, from
 * the box's left: left of the correction cards under it (centred, so 15px in)
 * and of a stacked card's side return (12px in).
 */
export const BACK_RISE = 4;

/** A correction card's width: narrower than an operation, centred under it. */
export const CORRECTION_WIDTH = 230;
/** A scrap end's width: `MethodFlow` centres it on its decision point. */
export const SCRAP_WIDTH = 160;
const CARD_OPERATIONS = 4;

/** A correction card's height for `n` operations, for stacking lanes. */
export function correctionCardHeight(n: number) {
  return (
    46 + 22 * Math.min(n, CARD_OPERATIONS) + (n > CARD_OPERATIONS ? 18 : 0)
  );
}

/** More about a box on hover. Phones cannot hover, and a tap must still select. */
function Hover({
  content,
  children
}: {
  content: ReactNode;
  children: ReactElement;
}) {
  const { isPhone } = useViewport();
  if (isPhone) return children;
  return (
    <HoverCard openDelay={300} closeDelay={60}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent
        side="bottom"
        align="start"
        className="w-80 space-y-2 p-3 text-xs"
      >
        {content}
      </HoverCardContent>
    </HoverCard>
  );
}

/** One labelled fact in a hover card. */
function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2">
      <span className="text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/**
 * How far down an operation's box the main line runs: through the middle of a
 * decision point, a join and the Done end, whatever the box's height, so the
 * line between them is straight.
 */
export const MAIN_LINE_Y = 78;
/** How far a 36px square turned 45° reaches past its own box. */
const DIAMOND_REACH = 7;
const onMainLine = { top: MAIN_LINE_Y };

/**
 * Left in, right out; returns come in from below, rejects leave from the top,
 * and a kit's parts come in at the top.
 */
function OperationHandles() {
  return (
    <>
      <Handle
        type="target"
        position={Position.Left}
        className={hidden}
        style={onMainLine}
      />
      <Handle
        type="source"
        position={Position.Right}
        className={hidden}
        style={onMainLine}
      />
      {/* A correction that continues comes in here, under the main line. */}
      <Handle
        id="continue"
        type="target"
        position={Position.Left}
        className={hidden}
        style={{ top: MAIN_LINE_Y + 34 }}
      />
      <Handle
        id="below"
        type="target"
        position={Position.Bottom}
        className={hidden}
      />
      {/* A later correction that goes back rises here, apart from "below". */}
      <Handle
        id="back"
        type="target"
        position={Position.Bottom}
        className={hidden}
        style={{ left: BACK_RISE }}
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
      {/* A kit's parts come in here from the box that issues the kit. */}
      <Handle
        id="above"
        type="target"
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
      case "unlimited-return":
        return t`This correction goes back to an earlier operation with no attempt limit.`;
      case "no-return-target":
        return t`The operation this correction goes back to is no longer in the routing.`;
      case "return-target-not-earlier":
        return t`The operation this correction goes back to does not come before the operation that leads to it.`;
      case "no-work-center":
        return t`This operation has no work center.`;
      case "no-supplier-process":
        return t`This operation has no supplier process.`;
      case "part-no-operation":
        return t`No operation issues this part.`;
      case "no-continuing-result":
        return t`No result of this step continues the routing.`;
      case "kit-part-listed-twice":
        return t`A part on this operation is also in a kit on this method, so the job issues it twice.`;
      case "trigger-step-off":
        return t`A rework path is triggered by an invisible step.`;
      case "return-target-off":
        return t`A rework path goes back to an invisible operation.`;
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

const CONSUMPTION_ICONS = {
  scan: LuScanLine,
  backflush: LuArrowDownToLine,
  made: LuFactory,
  noStock: LuMinus,
  notIssued: LuMinus
} satisfies Record<FlowPart["consumption"]["consumption"]["type"], unknown>;

/** How the floor consumes a part at its operation, as a mark with its words. */
function ConsumptionMark({
  type,
  number
}: {
  type: FlowPart["consumption"]["consumption"]["type"];
  /** The label of the operation that holds the part. */
  number: string;
}) {
  const label = useConsumptionLabel()(type, number);
  const Icon = CONSUMPTION_ICONS[type];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={label}
          className="nodrag flex shrink-0 text-muted-foreground"
        >
          <Icon className="size-3" />
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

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
  const number = op.label;

  const process = op.processId ? labels.processes[op.processId] : null;
  const details = (
    <>
      <div>
        <div className="text-muted-foreground">
          <Trans>
            Op {number} · {op.operationType}
          </Trans>
        </div>
        <div className="text-sm font-medium">
          {op.description || t`Untitled operation`}
        </div>
      </div>
      {process && <Fact label={<Trans>Process</Trans>}>{process}</Fact>}
      <Fact label={isOutside ? <Trans>Supplier</Trans> : <Trans>Where</Trans>}>
        {where ?? (isOutside ? t`No supplier process` : t`No work center`)}
      </Fact>
      {op.steps.length > 0 && (
        <Fact label={<Trans>Steps</Trans>}>
          <ol className="space-y-0.5">
            {op.steps.map((step, i) => (
              <li key={step.key} className="flex min-w-0 gap-1.5">
                <span className="tabular-nums text-muted-foreground">
                  {i + 1}
                </span>
                <span className="truncate">{step.name}</span>
                <span className="shrink-0 text-muted-foreground">
                  {step.type}
                </span>
              </li>
            ))}
          </ol>
        </Fact>
      )}
      {op.parts.length > 0 && (
        <Fact label={<Trans>Parts</Trans>}>
          <ul className="space-y-0.5">
            {op.parts.map((part) => (
              <li key={part.key} className="flex min-w-0 gap-1.5">
                <span className="truncate">
                  {labels.items[part.itemId]?.readableIdWithRevision ??
                    part.itemId}{" "}
                  <span className="text-muted-foreground">
                    {labels.items[part.itemId]?.name}
                  </span>
                </span>
                <span className="shrink-0 tabular-nums">×{part.quantity}</span>
              </li>
            ))}
          </ul>
        </Fact>
      )}
      {op.toolCount > 0 && (
        <Fact label={<Trans>Tools</Trans>}>{op.toolCount}</Fact>
      )}
      {!node.ghost && (
        <div className="text-muted-foreground">
          <Trans>Click to edit it.</Trans>
        </div>
      )}
    </>
  );

  return (
    <>
      <OperationHandles />
      <Hover content={details}>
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
                  <ConsumptionMark
                    type={part.consumption.consumption.type}
                    number={number}
                  />
                  <span className="truncate">
                    {labels.items[part.itemId]?.readableIdWithRevision ??
                      part.itemId}
                  </span>
                  <span className="text-muted-foreground">
                    ×{part.quantity}
                  </span>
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
              {isOutside && (
                <LuTruck className="size-3 text-muted-foreground" />
              )}
              <span
                className={cn("truncate", !where && "text-muted-foreground")}
              >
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
      </Hover>
    </>
  );
}

/** A correction: its operations in order, under the operation it fixes. */
function CorrectionNodeImpl(props: NodeProps) {
  const { node, warnings } = nodeData<"correction">(props);
  const { t } = useLingui();
  const labels = useLabels();
  const labelOf = useFlowEdgeLabel();
  const correction = node.correction;
  const operations = correction.operations.toSorted(
    (a, b) => a.order - b.order
  );
  const shown = operations.slice(0, CARD_OPERATIONS);
  const more = operations.length - shown.length;
  const attempts = correction.maxAttempts;
  const backTo = node.back?.to;
  const backThrough = node.back?.through;
  const details = (
    <>
      <div>
        <div className="text-muted-foreground">
          <Trans>Correction</Trans>
        </div>
        <div className="text-sm font-medium">{correction.name}</div>
      </div>
      {node.triggers.length > 0 && (
        <Fact label={<Trans>When</Trans>}>
          <ul className="space-y-0.5">
            {node.triggers.map(({ stepName, label }) => (
              <li key={stepName}>
                <Trans>
                  {stepName} is {labelOf(label)}
                </Trans>
              </li>
            ))}
          </ul>
        </Fact>
      )}
      <Fact label={<Trans>Then</Trans>}>
        <ol className="space-y-1">
          {operations.map((op, i) => (
            <li key={op.key}>
              <span className="tabular-nums text-muted-foreground">
                {i + 1}.{" "}
              </span>
              {op.description || t`Untitled operation`}
              <div className="text-muted-foreground">
                {op.workCenterId
                  ? labels.workCenters[op.workCenterId]
                  : t`No work center`}
                {op.steps.length > 0 && (
                  <>
                    {" · "}
                    <Plural
                      value={op.steps.length}
                      one="# step"
                      other="# steps"
                    />
                  </>
                )}
              </div>
            </li>
          ))}
        </ol>
      </Fact>
      {correction.materials.length > 0 && (
        <Fact label={<Trans>Parts</Trans>}>
          {correction.materials
            .map(
              (m) =>
                `${labels.items[m.itemId]?.readableIdWithRevision ?? m.itemId} ×${m.quantity}`
            )
            .join(", ")}
        </Fact>
      )}
      <Fact label={<Trans>After</Trans>}>
        {correction.returnTo === "Earlier Operation" ? (
          node.back ? (
            <Trans>
              Back to Op {backTo}, then through to Op {backThrough} again.
            </Trans>
          ) : (
            <Trans>Back to an earlier operation that is no longer set.</Trans>
          )
        ) : correction.returnTo === "Re-inspect" ? (
          attempts === null ? (
            <Trans>Back to be checked again, with no limit.</Trans>
          ) : (
            <Trans>
              Back to be checked again. After {attempts} attempts: scrap or a
              quality issue.
            </Trans>
          )
        ) : (
          <Trans>On to the next operation, without a second check.</Trans>
        )}
      </Fact>
    </>
  );
  return (
    <>
      <Handle
        id="in"
        type="target"
        position={Position.Right}
        className={hidden}
      />
      <Handle
        id="up"
        type="source"
        position={Position.Top}
        className={hidden}
      />
      <Handle
        id="left"
        type="source"
        position={Position.Left}
        className={hidden}
      />
      <Handle
        id="down"
        type="source"
        position={Position.Bottom}
        className={hidden}
      />
      <Hover content={details}>
        <div
          style={{ width: CORRECTION_WIDTH }}
          className="cursor-default rounded-lg border border-dashed border-muted-foreground/60 bg-card px-3 py-2 shadow-sm"
        >
          <div className="flex h-5 items-center gap-1.5 text-xs font-semibold">
            <LuRotateCcw className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{correction.name}</span>
            <WarningMark codes={warnings} />
          </div>
          <ol className="mt-1.5">
            {shown.map((op, i) => (
              <li
                key={op.key}
                className="flex h-[22px] min-w-0 items-center gap-1.5 text-xs"
              >
                <span className="w-3 shrink-0 tabular-nums text-muted-foreground">
                  {i + 1}
                </span>
                <OperationTypeIcon
                  type={op.operationType}
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
                <span className="truncate">
                  {op.description || t`Untitled operation`}
                </span>
              </li>
            ))}
            {more > 0 && (
              <li className="h-[18px] pl-[1.125rem] text-[0.6875rem] text-muted-foreground">
                <Trans>+{more} more</Trans>
              </li>
            )}
          </ol>
        </div>
      </Hover>
    </>
  );
}

function DecisionNodeImpl(props: NodeProps) {
  const { node, warnings, onSelect } = nodeData<"decision">(props);
  const labelOf = useFlowEdgeLabel();
  const step = node.step;
  const unit = step.unitOfMeasureCode ?? "";
  const details = (
    <>
      <div>
        <div className="text-muted-foreground">
          <Trans>A step result decides the path</Trans>
        </div>
        <div className="text-sm font-medium">{node.stepName}</div>
      </div>
      <Fact label={<Trans>Step type</Trans>}>{step.type}</Fact>
      {step.type === "Measurement" &&
        (step.minValue !== null || step.maxValue !== null) && (
          <Fact label={<Trans>Limits</Trans>}>
            {step.minValue ?? "–"} – {step.maxValue ?? "–"} {unit}
          </Fact>
        )}
      {step.type === "List" && step.listValues.length > 0 && (
        <Fact label={<Trans>Results</Trans>}>{step.listValues.join(", ")}</Fact>
      )}
      <Fact label={<Trans>Paths</Trans>}>
        <ul className="space-y-0.5">
          {node.results.map(({ label, correction }) => (
            <li key={`${correction}:${JSON.stringify(label)}`}>
              {labelOf(label)} → {correction}
            </li>
          ))}
          <li className="text-muted-foreground">
            <Trans>Other results → the next operation</Trans>
          </li>
        </ul>
      </Fact>
      <div className="text-muted-foreground">
        <Trans>Click to edit the step.</Trans>
      </div>
    </>
  );
  return (
    <>
      {/* The diamond's corners reach past its box: the arrows meet them. */}
      <Handle
        type="target"
        position={Position.Left}
        className={hidden}
        style={{ left: -DIAMOND_REACH }}
      />
      <Handle
        type="source"
        position={Position.Right}
        className={hidden}
        style={{ right: -DIAMOND_REACH }}
      />
      <Handle
        id="down"
        type="source"
        position={Position.Bottom}
        className={hidden}
        style={{ bottom: -DIAMOND_REACH }}
      />
      <Handle
        id="up"
        type="source"
        position={Position.Top}
        className={hidden}
        style={{ top: -DIAMOND_REACH }}
      />
      <Hover content={details}>
        <button
          type="button"
          onClick={() => onSelect(node.stepKey)}
          aria-label={node.stepName}
          className="nodrag grid size-9 rotate-45 place-items-center rounded-sm border-2 border-foreground/70 bg-card hover:bg-accent"
        >
          <span className="-rotate-45 text-xs font-semibold">?</span>
        </button>
      </Hover>
      {/* Right of the arrow that drops to the corrections, never across it. */}
      <span className="absolute left-[calc(50%+12px)] top-full mt-1 flex w-24 items-start gap-1 text-left text-[0.6875rem] leading-tight text-muted-foreground">
        <span className="line-clamp-2">{node.stepName}</span>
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
      <Tooltip>
        <TooltipTrigger asChild>
          <div
            style={
              node.end === "scrap-or-issue" ? { width: SCRAP_WIDTH } : undefined
            }
            className={cn(
              "cursor-default whitespace-nowrap rounded-full border bg-card px-3 py-1 text-center text-xs font-medium",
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
        </TooltipTrigger>
        <TooltipContent className="max-w-64">
          {node.end === "done" ? (
            <Trans>A unit that passes every operation is complete.</Trans>
          ) : node.end === "scrap-or-issue" ? (
            <Trans>
              A unit the correction could not fix in its attempts: the floor
              scraps it or raises a quality issue.
            </Trans>
          ) : (
            <Trans>
              Units this inspection rejects: the floor chooses rework or scrap.
            </Trans>
          )}
        </TooltipContent>
      </Tooltip>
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
  correction: memo(CorrectionNodeImpl),
  decision: memo(DecisionNodeImpl),
  join: memo(JoinNodeImpl),
  end: memo(EndNodeImpl),
  lane: memo(LaneNodeImpl)
};
