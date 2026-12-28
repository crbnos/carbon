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
  LuNetwork,
  LuRotateCcw,
  LuTriangleAlert,
  LuTruck
} from "react-icons/lu";
import { OperationTypeIcon, ProcedureStepTypeIcon } from "~/components/Icons";
import type { FlowOperation } from "./flow-input";
import type { FlowNode } from "./flow-layout";
import type { FlowWarningCode } from "./flow-warnings";
import { ConsumptionMark } from "./MaterialFacts";
import { useFlowEdgeLabel } from "./MethodFlowEdges";
import { useWarningText } from "./MethodWarnings";
import { useSelection } from "./selection";
import { useLabels, useMethodEditor } from "./state/hooks";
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

type OperationFlowNode = Extract<FlowNode, { kind: "operation" }>;
type CorrectionFlowNode = Extract<FlowNode, { kind: "correction" }>;
type FlowLabels = ReturnType<typeof useLabels>;

const isOutsideOperation = (op: FlowOperation) =>
  op.operationType === "Outside Processing";

/** The name of the work center, or of the supplier process when outside. */
function placeNameOf(op: FlowOperation, labels: FlowLabels) {
  if (isOutsideOperation(op))
    return op.operationSupplierProcessId
      ? labels.supplierProcesses[op.operationSupplierProcessId]
      : null;
  return op.workCenterId ? labels.workCenters[op.workCenterId] : null;
}

/** Where an operation runs, and the words shown when nothing is set. */
function useOperationPlace(op: FlowOperation) {
  const { t } = useLingui();
  const labels = useLabels();
  const isOutside = isOutsideOperation(op);
  const where = placeNameOf(op, labels);
  const missing = isOutside ? t`No supplier process` : t`No work center`;
  return { isOutside, where, shown: where ?? missing };
}

function PlaceLabel({ isOutside }: { isOutside: boolean }) {
  return isOutside ? <Trans>Supplier</Trans> : <Trans>Where</Trans>;
}

function DetailSteps({ steps }: { steps: FlowOperation["steps"] }) {
  if (steps.length === 0) return null;
  return (
    <Fact label={<Trans>Steps</Trans>}>
      <ol className="space-y-0.5">
        {steps.map((step, i) => (
          <li key={step.key} className="flex min-w-0 gap-1.5">
            <span className="tabular-nums text-muted-foreground">{i + 1}</span>
            <span className="truncate">{step.name}</span>
            <span className="shrink-0 text-muted-foreground">{step.type}</span>
          </li>
        ))}
      </ol>
    </Fact>
  );
}

function DetailParts({ parts }: { parts: FlowOperation["parts"] }) {
  const labels = useLabels();
  if (parts.length === 0) return null;
  return (
    <Fact label={<Trans>Parts</Trans>}>
      <ul className="space-y-0.5">
        {parts.map((part) => (
          <li key={part.key} className="flex min-w-0 gap-1.5">
            <span className="truncate">
              {labels.items[part.itemId]?.readableIdWithRevision ?? part.itemId}{" "}
              <span className="text-muted-foreground">
                {labels.items[part.itemId]?.name}
              </span>
            </span>
            <span className="shrink-0 tabular-nums">×{part.quantity}</span>
          </li>
        ))}
      </ul>
    </Fact>
  );
}

/** An operation's hover card. */
function OperationDetails({ node }: { node: OperationFlowNode }) {
  const { t } = useLingui();
  const labels = useLabels();
  const op = node.operation;
  const number = op.label;
  const { isOutside, shown } = useOperationPlace(op);
  const process = op.processId ? labels.processes[op.processId] : null;
  return (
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
      <Fact label={<PlaceLabel isOutside={isOutside} />}>{shown}</Fact>
      <DetailSteps steps={op.steps} />
      <DetailParts parts={op.parts} />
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
}

function OperationTitle({
  node,
  warnings
}: {
  node: OperationFlowNode;
  warnings: FlowWarningCode[];
}) {
  const { t } = useLingui();
  const op = node.operation;
  const number = op.label;
  return (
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
  );
}

const hasControls = (op: FlowOperation) =>
  op.steps.length > 0 || op.parameterCount > 0 || op.procedureId !== null;

function OperationControls({
  op,
  onSelect
}: {
  op: FlowOperation;
  onSelect: (key: RowKey) => void;
}) {
  const labels = useLabels();
  if (!hasControls(op)) return null;
  const procedure = op.procedureId ? labels.procedures[op.procedureId] : null;
  return (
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
      {procedure && <Chip>{procedure}</Chip>}
    </Side>
  );
}

function PartChip({
  part,
  operation,
  onOpenChild
}: {
  part: FlowOperation["parts"][number];
  operation: string;
  onOpenChild: (childMethodId: string) => void;
}) {
  const { t } = useLingui();
  const item = useLabels().items[part.itemId];
  const childMethodId = part.childMethodId;
  return (
    <Chip title={item?.name}>
      <ConsumptionMark
        type={part.consumption.consumption.type}
        operation={operation}
        className="nodrag [&>svg]:size-3"
      />
      <span className="truncate">
        {item?.readableIdWithRevision ?? part.itemId}
      </span>
      <span className="text-muted-foreground">×{part.quantity}</span>
      {childMethodId && (
        <button
          type="button"
          className="nodrag text-primary hover:underline"
          aria-label={t`Open flow`}
          title={t`Open flow`}
          onClick={(event) => {
            event.stopPropagation();
            onOpenChild(childMethodId);
          }}
        >
          <LuNetwork className="size-3" />
        </button>
      )}
    </Chip>
  );
}

function OperationParts({
  op,
  onOpenChild
}: {
  op: FlowOperation;
  onOpenChild: (childMethodId: string) => void;
}) {
  if (op.parts.length === 0) return null;
  const shownParts = op.parts.slice(0, MAX_PARTS);
  const moreParts = op.parts.length - shownParts.length;
  return (
    <Side label={<Trans>Parts</Trans>}>
      {shownParts.map((part) => (
        <PartChip
          key={part.key}
          part={part}
          operation={op.label}
          onOpenChild={onOpenChild}
        />
      ))}
      {moreParts > 0 && (
        <span className="text-muted-foreground">
          <Trans>+{moreParts} more</Trans>
        </span>
      )}
    </Side>
  );
}

function OperationPlace({ op }: { op: FlowOperation }) {
  const { isOutside, where, shown } = useOperationPlace(op);
  return (
    <div className="border-t border-border">
      <Side label={<PlaceLabel isOutside={isOutside} />}>
        {isOutside && <LuTruck className="size-3 text-muted-foreground" />}
        <span className={cn("truncate", !where && "text-muted-foreground")}>
          {shown}
        </span>
        {op.toolCount > 0 && (
          <Chip>
            <Plural value={op.toolCount} one="# tool" other="# tools" />
          </Chip>
        )}
      </Side>
    </div>
  );
}

function OperationProcess({ op }: { op: FlowOperation }) {
  const labels = useLabels();
  const process = op.processId ? labels.processes[op.processId] : null;
  if (!process) return null;
  return (
    <div className="truncate border-t border-border px-3 py-1 text-[0.6875rem] text-muted-foreground">
      {process}
    </div>
  );
}

function operationBoxClass(node: OperationFlowNode, isSelected: boolean) {
  if (node.ghost)
    return cn(
      "rounded-lg border bg-card text-left shadow-sm",
      "border-dashed border-red-600/60 opacity-60"
    );
  return cn(
    "rounded-lg border bg-card text-left shadow-sm",
    "transition-shadow hover:shadow-md",
    node.rework ? "border-dashed border-muted-foreground/60" : "border-border",
    isSelected && "ring-2 ring-primary"
  );
}

function OperationNodeImpl(props: NodeProps) {
  const { node, warnings, onSelect, onOpenChild } =
    nodeData<"operation">(props);
  const { selected } = useSelection();
  const op = node.operation;
  return (
    <>
      <OperationHandles />
      <Hover content={<OperationDetails node={node} />}>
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
          className={operationBoxClass(node, selected.has(op.key))}
        >
          <OperationTitle node={node} warnings={warnings} />
          <OperationControls op={op} onSelect={onSelect} />
          <OperationParts op={op} onOpenChild={onOpenChild} />
          <OperationPlace op={op} />
          <OperationProcess op={op} />
        </div>
      </Hover>
    </>
  );
}

const inOrder = (correction: CorrectionFlowNode["correction"]) =>
  correction.operations.toSorted((a, b) => a.order - b.order);

function CorrectionTriggers({
  triggers
}: {
  triggers: CorrectionFlowNode["triggers"];
}) {
  const labelOf = useFlowEdgeLabel();
  if (triggers.length === 0) return null;
  return (
    <Fact label={<Trans>When</Trans>}>
      <ul className="space-y-0.5">
        {triggers.map(({ stepName, label }) => (
          <li key={stepName}>
            <Trans>
              {stepName} is {labelOf(label)}
            </Trans>
          </li>
        ))}
      </ul>
    </Fact>
  );
}

function CorrectionSteps({
  operations
}: {
  operations: CorrectionFlowNode["correction"]["operations"];
}) {
  const { t } = useLingui();
  const labels = useLabels();
  return (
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
  );
}

/** Where the unit goes after the correction, in a sentence. */
function CorrectionAfter({ node }: { node: CorrectionFlowNode }) {
  const { returnTo, maxAttempts: attempts } = node.correction;
  const backTo = node.back?.to;
  const backThrough = node.back?.through;
  const step = node.startsAt?.number;
  const stepName = node.startsAt?.name;
  if (returnTo === "Earlier Operation")
    return node.back && step ? (
      <Trans>
        Back to Op {backTo}, step {step} ({stepName}), then through to Op{" "}
        {backThrough} again.
      </Trans>
    ) : node.back ? (
      <Trans>
        Back to Op {backTo}, then through to Op {backThrough} again.
      </Trans>
    ) : (
      <Trans>Back to an earlier operation that is no longer set.</Trans>
    );
  if (returnTo === "Re-inspect" && step)
    return attempts === null ? (
      <Trans>
        Back to step {step} ({stepName}) and every step after it, with no limit.
      </Trans>
    ) : (
      <Trans>
        Back to step {step} ({stepName}) and every step after it. After{" "}
        {attempts} attempts: scrap or a quality issue.
      </Trans>
    );
  if (returnTo === "Re-inspect")
    return attempts === null ? (
      <Trans>Back to be checked again, with no limit.</Trans>
    ) : (
      <Trans>
        Back to be checked again. After {attempts} attempts: scrap or a quality
        issue.
      </Trans>
    );
  return <Trans>On to the next operation, without a second check.</Trans>;
}

/** A correction's hover card. */
function CorrectionDetails({
  node,
  editable
}: {
  node: CorrectionFlowNode;
  editable: boolean;
}) {
  const labels = useLabels();
  const correction = node.correction;
  return (
    <>
      <div>
        <div className="text-muted-foreground">
          <Trans>Correction</Trans>
        </div>
        <div className="text-sm font-medium">{correction.name}</div>
      </div>
      <CorrectionTriggers triggers={node.triggers} />
      <CorrectionSteps operations={inOrder(correction)} />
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
        <CorrectionAfter node={node} />
      </Fact>
      {editable && (
        <div className="text-muted-foreground">
          <Trans>Click to edit the correction.</Trans>
        </div>
      )}
    </>
  );
}

function CorrectionHandles() {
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
    </>
  );
}

/** The card's first operations, and how many more it has. */
function CorrectionOperations({
  correction
}: {
  correction: CorrectionFlowNode["correction"];
}) {
  const { t } = useLingui();
  const operations = inOrder(correction);
  const shown = operations.slice(0, CARD_OPERATIONS);
  const more = operations.length - shown.length;
  return (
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
  );
}

/** What makes the card a button, when a click opens the correction. */
function openProps(name: string, onOpen: () => void) {
  return {
    role: "button",
    tabIndex: 0,
    "aria-label": name,
    onClick: onOpen,
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onOpen();
      }
    }
  };
}

/** A correction: its operations in order, under the operation it fixes. */
function CorrectionNodeImpl(props: NodeProps) {
  const { node, warnings, onSelect } = nodeData<"correction">(props);
  const { selected } = useSelection();
  // An item method's correction is a row of the editor: a click opens it.
  // A job's is the document's alone.
  const rowKey = `correction:${node.correction.id}` as RowKey;
  const editable = useMethodEditor((s) => s.model.rows.has(rowKey));
  const correction = node.correction;
  return (
    <>
      <CorrectionHandles />
      <Hover content={<CorrectionDetails node={node} editable={editable} />}>
        <div
          {...(editable
            ? openProps(correction.name, () => onSelect(rowKey))
            : {})}
          style={{ width: CORRECTION_WIDTH }}
          className={cn(
            "rounded-lg border border-dashed border-muted-foreground/60 bg-card px-3 py-2 shadow-sm",
            editable
              ? "nodrag cursor-pointer hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              : "cursor-default",
            selected.has(rowKey) && "ring-2 ring-primary"
          )}
        >
          <div className="flex h-5 items-center gap-1.5 text-xs font-semibold">
            <LuRotateCcw className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{correction.name}</span>
            <WarningMark codes={warnings} />
          </div>
          <CorrectionOperations correction={correction} />
        </div>
      </Hover>
    </>
  );
}

function DecisionNodeImpl(props: NodeProps) {
  const { node, warnings, onSelect } = nodeData<"decision">(props);
  const labelOf = useFlowEdgeLabel();
  const first = node.steps[0]!.step;
  const details = (
    <>
      <div className="text-muted-foreground">
        {node.steps.length === 1 ? (
          <Trans>A step result decides the path</Trans>
        ) : (
          <Trans>Step results decide the path</Trans>
        )}
      </div>
      {node.steps.map(({ step, number, of, results }) => (
        <div
          key={step.key}
          className="space-y-1.5 border-t pt-2 first:border-t-0 first:pt-0"
        >
          <div className="text-sm font-medium">{step.name}</div>
          <Fact label={<Trans>Checked at</Trans>}>
            <Trans>
              Step {number} of {of}
            </Trans>
          </Fact>
          <Fact label={<Trans>Step type</Trans>}>{step.type}</Fact>
          {step.type === "Measurement" &&
            (step.minValue !== null || step.maxValue !== null) && (
              <Fact label={<Trans>Limits</Trans>}>
                {step.minValue ?? "–"} – {step.maxValue ?? "–"}{" "}
                {step.unitOfMeasureCode ?? ""}
              </Fact>
            )}
          {step.type === "List" && step.listValues.length > 0 && (
            <Fact label={<Trans>Results</Trans>}>
              {step.listValues.join(", ")}
            </Fact>
          )}
          <Fact label={<Trans>Paths</Trans>}>
            <ul className="space-y-0.5">
              {results.map(({ label, correction }) => (
                <li key={`${correction}:${JSON.stringify(label)}`}>
                  {labelOf(label)} → {correction}
                </li>
              ))}
            </ul>
          </Fact>
        </div>
      ))}
      <div className="text-muted-foreground">
        <Trans>Other results → the next operation</Trans>
      </div>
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
          onClick={() => onSelect(first.key)}
          aria-label={first.name}
          className="nodrag grid size-9 rotate-45 place-items-center rounded-sm border-2 border-foreground/70 bg-card hover:bg-accent"
        >
          <span className="-rotate-45 text-xs font-semibold">?</span>
        </button>
      </Hover>
      {/* Right of the arrow that drops to the corrections, never across it:
          one label, a line per step that decides here. */}
      <span className="absolute left-[calc(50%+12px)] top-full mt-1 flex w-24 items-start gap-1 text-left text-[0.6875rem] leading-tight text-muted-foreground">
        <span className="flex min-w-0 flex-col gap-1">
          {node.steps.map(({ step, number, of }) => (
            <button
              key={step.key}
              type="button"
              onClick={() => onSelect(step.key)}
              className="nodrag text-left hover:text-foreground hover:underline"
            >
              <span className="block tabular-nums">
                <Trans>
                  Step {number} of {of}
                </Trans>
              </span>
              <span className="line-clamp-2">{step.name}</span>
            </button>
          ))}
        </span>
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
