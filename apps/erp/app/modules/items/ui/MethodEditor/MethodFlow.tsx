// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  cn,
  HStack,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Subheading,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  Background,
  type Edge,
  MarkerType,
  MiniMap,
  type Node,
  type NodeChange,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow
} from "@xyflow/react";
import {
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState
} from "react";
import { LuArrowLeft, LuInfo, LuMaximize } from "react-icons/lu";
import { Link, useSearchParams } from "react-router";
import { type FlowInput, flowInputOf } from "./flow-input";
import {
  type FlowEdge,
  type FlowNode,
  layoutMethodFlow,
  type MethodFlowLayout
} from "./flow-layout";
import {
  type FlowWarning,
  type FlowWarningCode,
  methodFlowWarnings
} from "./flow-warnings";
import {
  type Around,
  type FlowEdgeData,
  type FlowRoute,
  methodFlowEdgeTypes
} from "./MethodFlowEdges";
import {
  BACK_RISE,
  BOX_WIDTH,
  CORRECTION_WIDTH,
  correctionCardHeight,
  SCRAP_WIDTH,
  type FlowNodeData,
  methodFlowNodeTypes
} from "./MethodFlowNodes";
import { useMethodEditor } from "./state/hooks";
import type { RowKey } from "./state/model";

const COLUMN = BOX_WIDTH + 160;
const SLOT = 230;
const LANE_GAP = 70;
const proOptions = { hideAttribution: true };
const NO_WARNINGS: FlowWarningCode[] = [];
/** Fit measures the boxes alone: room on the left for the labels beside a first lane's arrows. */
const FIT_PADDING = {
  top: 0.15,
  right: 0.15,
  bottom: 0.15,
  left: "140px"
} as const;
/** Fit under the toolbar that lies over the canvas (`underToolbar`): its height, then clear of it. */
const FIT_PADDING_UNDER_TOOLBAR = { ...FIT_PADDING, top: "96px" } as const;
/** How far below the lowest lane the first back channel runs, and the step between channels. */
const BACK_CHANNEL_GAP = 28;
const BACK_CHANNEL_STEP = 22;
/**
 * Where a card with another under it drops to its back channel, from the
 * column's left: right of a later card's rise (`BACK_RISE`), left of the cards.
 */
const BACK_DROP = 9;
/** How far left of a column a return around a stacked box rises, and the step between several. */
const GUTTER = 20;
const GUTTER_STEP = 10;
/** A decision point's left, after its operation's box, and its width. */
const DECISION_LEFT = BOX_WIDTH + 30;
const DECISION_SIZE = 36;

/**
 * The room a join point adds after its column: the "Other results" label of
 * a decision point fits between the point and the join, and the lines that
 * meet there rise clear of the step name under the decision point.
 */
const JOIN_ROOM = 60;

/** How far each place moves right for the join points before it. */
type Shift = (column: number) => number;

function joinShift(nodes: FlowNode[]): Shift {
  const joins = nodes
    .filter((node) => node.kind === "join")
    .map((node) => node.column);
  return (column) =>
    joins.filter((join) => join < column).length * JOIN_ROOM +
    (joins.includes(column) ? JOIN_ROOM : 0);
}

/** A column's left edge; a decision point and a join point sit in the gap after the box. */
function xOf(column: number, shift: Shift) {
  // Columns are never negative, so `% 1` is the fraction after the box.
  const part = column % 1;
  const whole = column - part;
  return (
    whole * COLUMN +
    shift(column) +
    (part === 0 ? 0 : part <= 0.5 ? DECISION_LEFT : BOX_WIDTH + 110)
  );
}

/** Where a column's decision point drops its arrows: its middle. A rework card
 * sits half a column on, so `trunc` takes the grid column (never negative). */
const trunkXOf = (column: number, shift: Shift) =>
  Math.trunc(column) * COLUMN +
  shift(column) +
  DECISION_LEFT +
  DECISION_SIZE / 2;

/** How tall a node is, near enough to stack lanes without overlap. */
function heightOf(node: FlowNode) {
  switch (node.kind) {
    case "correction":
      return correctionCardHeight(node.correction.operations.length);
    case "operation":
      return SLOT;
    case "end":
      return 30;
    default:
      return 0;
  }
}

/**
 * The top of each lane: the main line at 0, ends above it, the lanes below.
 * A lane shares a row with others whose columns it does not overlap; a row
 * is as tall as its tallest lane.
 */
function laneTops(nodes: FlowNode[]) {
  const height = new Map<number, number>();
  const span = new Map<number, [number, number]>();
  for (const node of nodes) {
    if (node.lane <= 0) continue;
    height.set(
      node.lane,
      Math.max(height.get(node.lane) ?? 0, node.slot * SLOT + heightOf(node))
    );
    const [from, to] = span.get(node.lane) ?? [node.column, node.column];
    span.set(node.lane, [
      Math.min(from, node.column),
      Math.max(to, node.column)
    ]);
  }
  const tops = new Map<number, number>([
    [-1, -90],
    [0, 0]
  ]);
  const rows: { spans: [number, number][]; height: number }[] = [];
  const rowOf = new Map<number, number>();
  for (const lane of [...height.keys()].toSorted((a, b) => a - b)) {
    const [from, to] = span.get(lane)!;
    const fits = (row: (typeof rows)[number]) =>
      row.spans.every(([a, b]) => to < a || b < from);
    let index = rows.findIndex(fits);
    if (index === -1) index = rows.push({ spans: [], height: 0 }) - 1;
    rows[index]!.spans.push([from, to]);
    rows[index]!.height = Math.max(rows[index]!.height, height.get(lane)!);
    rowOf.set(lane, index);
  }
  let next = mainSlots(nodes) * SLOT + LANE_GAP;
  const rowTops = rows.map((row) => {
    const top = next;
    next += row.height + LANE_GAP;
    return top;
  });
  for (const [lane, row] of rowOf) tops.set(lane, rowTops[row]!);
  return tops;
}

/** How far down from its lane's top each kind sits, so small marks line up with a box's middle. */
function yOffset(node: FlowNode) {
  switch (node.kind) {
    case "decision":
      return 60;
    case "join":
      return 68;
    case "end":
      return node.lane === 0 ? 66 : node.lane > 0 ? 22 : 0;
    case "lane":
      return -30;
    default:
      return 0;
  }
}

function xOfNode(node: FlowNode, shift: Shift) {
  if (node.kind === "correction")
    return (
      Math.trunc(node.column) * COLUMN +
      shift(node.column) +
      (BOX_WIDTH - CORRECTION_WIDTH) / 2
    );
  if (node.kind === "end" && node.end === "scrap-or-issue")
    return trunkXOf(node.column, shift) - SCRAP_WIDTH / 2;
  return xOf(node.column, shift);
}

// xyflow's default minimap grey matches its mask, so the boxes disappear.
const miniMapColor = (node: Node) =>
  node.type === "lane" ? "transparent" : "hsl(var(--muted-foreground) / 0.5)";

function mainSlots(nodes: FlowNode[]) {
  let slots = 1;
  for (const node of nodes)
    if (node.lane === 0) slots = Math.max(slots, node.slot + 1);
  return slots;
}

type Handles = { sourceHandle?: string; targetHandle?: string };

const HANDLES: Partial<Record<FlowEdge["kind"], Handles>> = {
  result: { sourceHandle: "down", targetHandle: "in" },
  exit: { sourceHandle: "up", targetHandle: "below" },
  rework: { sourceHandle: "down" },
  reject: { sourceHandle: "up", targetHandle: "below" },
  // Over the boxes, clear of the main line and the lanes below it.
  use: { sourceHandle: "up", targetHandle: "above" }
};

/** The warnings a box shows: its operation's, its steps' or its correction's. */
function warningTargets(node: FlowNode): string[] {
  switch (node.kind) {
    case "operation":
      return [node.operation.key];
    case "decision":
      return node.steps.map(({ step }) => step.key);
    case "correction":
      return [`correction:${node.correction.id}`];
    default:
      return [];
  }
}

function toReactFlow(
  layout: MethodFlowLayout,
  warnings: FlowWarning[],
  callbacks: Omit<FlowNodeData, "node" | "warnings">
): { nodes: Node[]; edges: Edge[] } {
  const codesOf = new Map<string, FlowWarningCode[]>();
  for (const warning of warnings) {
    const list = codesOf.get(warning.target);
    if (list) list.push(warning.code);
    else codesOf.set(warning.target, [warning.code]);
  }
  const codesOfNode = (node: FlowNode) => {
    const targets = warningTargets(node);
    if (targets.length === 1) return codesOf.get(targets[0]!) ?? NO_WARNINGS;
    const codes = targets.flatMap((target) => codesOf.get(target) ?? []);
    return codes.length > 0 ? [...new Set(codes)] : NO_WARNINGS;
  };
  const tops = laneTops(layout.nodes);
  const shift = joinShift(layout.nodes);
  const position = new Map<string, { x: number; y: number }>();
  for (const node of layout.nodes)
    position.set(node.id, {
      x: xOfNode(node, shift),
      y: (tops.get(node.lane) ?? 0) + node.slot * SLOT + yOffset(node)
    });
  // Every node id was placed above; an edge that names another is a layout bug.
  const positionOf = (id: string) => {
    const placed = position.get(id);
    if (!placed) throw new Error(`No position for flow node ${id}`);
    return placed;
  };
  const nodes: Node[] = layout.nodes.map((node) => ({
    id: node.id,
    type: node.kind,
    position: positionOf(node.id),
    data: {
      node,
      warnings: codesOfNode(node),
      ...callbacks
    } satisfies FlowNodeData,
    selectable: false,
    draggable: false
  }));

  // A card under another in its column returns up the column's left edge,
  // clear of the card above it. A card with another under it that goes back
  // drops down that edge, clear of the card below it.
  const byId = new Map(layout.nodes.map((node) => [node.id, node]));
  const stacked = new Set<string>();
  const covered = new Set<string>();
  const firstInColumn = new Map<number, { id: string; y: number }>();
  const lastInColumn = new Map<number, { id: string; y: number }>();
  for (const node of layout.nodes) {
    if (node.kind !== "correction") continue;
    const y = positionOf(node.id).y;
    const first = firstInColumn.get(node.column);
    if (!first || y < first.y) {
      if (first) stacked.add(first.id);
      firstInColumn.set(node.column, { id: node.id, y });
    } else stacked.add(node.id);
    const last = lastInColumn.get(node.column);
    if (!last || y > last.y) {
      if (last) covered.add(last.id);
      lastInColumn.set(node.column, { id: node.id, y });
    } else covered.add(node.id);
  }

  // Each arrow back to an earlier operation runs on its own channel below
  // every lane. The shortest runs highest, so a longer one passes outside it
  // and never crosses it.
  let lowest = 0;
  for (const node of layout.nodes)
    lowest = Math.max(lowest, positionOf(node.id).y + heightOf(node));
  const backChannel = new Map(
    layout.edges
      .filter((edge) => edge.label && "back" in edge.label)
      .map((edge) => ({
        id: edge.id,
        span: Math.abs(positionOf(edge.source).x - positionOf(edge.target).x)
      }))
      .toSorted((a, b) => a.span - b.span || a.id.localeCompare(b.id))
      .map(({ id }, i) => [
        id,
        lowest + BACK_CHANNEL_GAP + i * BACK_CHANNEL_STEP
      ])
  );

  // Operations that run together stack in a column. A return into one with
  // another under it goes around that box (`around`), each on its own gutter:
  // the one from nearest innermost, so none crosses another.
  const boxTop = new Map<string, number>();
  for (const node of layout.nodes)
    if (node.kind === "operation" && node.lane === 0)
      boxTop.set(`${node.column}:${node.slot}`, positionOf(node.id).y);
  const nextTopOf = (node: FlowNode) =>
    node.kind === "operation" && node.lane === 0
      ? boxTop.get(`${node.column}:${node.slot + 1}`)
      : undefined;
  const aroundOf = new Map<string, Around>();
  const blocked = layout.edges
    .filter(
      (edge) =>
        edge.kind === "return" &&
        !(edge.label && "continue" in edge.label) &&
        nextTopOf(byId.get(edge.target)!) !== undefined
    )
    .map((edge) => ({
      edge,
      column: byId.get(edge.target)!.column,
      from: backChannel.get(edge.id) ?? positionOf(edge.source).y
    }))
    .toSorted((a, b) => a.from - b.from || a.edge.id.localeCompare(b.edge.id));
  const stepsUsed = new Map<number, number>();
  for (const { edge, column } of blocked) {
    const step = stepsUsed.get(column) ?? 0;
    stepsUsed.set(column, step + 1);
    aroundOf.set(edge.id, {
      gutterX: xOf(column, shift) - GUTTER - step * GUTTER_STEP,
      nextTop: nextTopOf(byId.get(edge.target)!)!,
      step
    });
  }

  const edges: Edge[] = layout.edges.map((edge) => {
    const target = byId.get(edge.target)!;
    const source = byId.get(edge.source)!;
    const around = aroundOf.get(edge.id);
    let handles: Handles = HANDLES[edge.kind] ?? {};
    let route: FlowRoute | undefined;
    const channelY = backChannel.get(edge.id);
    if (channelY !== undefined) {
      const dropX = covered.has(source.id)
        ? xOf(source.column, shift) + BACK_DROP
        : undefined;
      handles = {
        sourceHandle: dropX === undefined ? "down" : "left",
        targetHandle: "back"
      };
      route = {
        type: "back",
        channelY,
        riseX: positionOf(target.id).x + BACK_RISE,
        dropX,
        around
      };
      if (around) handles = { ...handles, targetHandle: "below" };
    } else if (target.kind === "join") {
      route = { type: "merge" };
    } else if (source.kind === "join") {
      route = { type: "split" };
    } else if (edge.kind === "result" && target.kind === "correction") {
      route = {
        type: "trunk",
        trunkX: trunkXOf(target.column, shift),
        channelY: positionOf(target.id).y - 24
      };
    } else if (
      edge.kind === "return" &&
      edge.label &&
      "continue" in edge.label
    ) {
      const intoEnd = target.kind === "end";
      handles = {
        sourceHandle: "down",
        targetHandle: intoEnd ? "below" : "continue"
      };
      route = { type: "under", enter: intoEnd ? "below" : "left" };
    } else if (around) {
      handles = { sourceHandle: "left", targetHandle: "below" };
      route = { type: "around", ...around };
    } else if (edge.kind === "return" && stacked.has(edge.source)) {
      handles = { sourceHandle: "left", targetHandle: "below" };
      route = { type: "side", riseX: xOf(target.column, shift) + 12 };
    } else if (edge.kind === "return") {
      handles = { sourceHandle: "up", targetHandle: "below" };
    }
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      ...handles,
      type: "flow",
      data: {
        kind: edge.kind,
        label: edge.label,
        route
      } satisfies FlowEdgeData,
      markerEnd: {
        type: MarkerType.ArrowClosed,
        width: 14,
        height: 14,
        color: "hsl(var(--muted-foreground))"
      }
    };
  });
  return { nodes, edges };
}

/** The method as the flow reads it, again after each change to the model. */
function useFlowInput(): FlowInput {
  const model = useMethodEditor((s) => s.model);
  const head = useMethodEditor((s) => s.head);
  // The store's labels, not the head's: they hold items picked since the load.
  const labels = useMethodEditor((s) => s.labels);
  // The model changes in place: `version` reads it again when it does.
  const version = useMethodEditor((s) => s.version);
  return useMemo(
    () => flowInputOf(model, { ...head, labels }),
    // oxlint-disable-next-line react/exhaustive-deps -- version marks an in-place change of model
    [model, head, labels, version]
  );
}

type Size = { width: number; height: number };

/**
 * Lays the sizes xyflow measures over the derived nodes. A controlled flow
 * hands its measurements back only through `onNodesChange`, and the minimap
 * draws a node only once its size is on the node itself.
 */
function useMeasuredNodes(nodes: Node[]) {
  const [sizes, setSizes] = useState<ReadonlyMap<string, Size>>(new Map());
  const onNodesChange = useCallback((changes: NodeChange[]) => {
    const measured = changes.flatMap((change) =>
      change.type === "dimensions" && change.dimensions
        ? [[change.id, change.dimensions] as const]
        : []
    );
    if (measured.length === 0) return;
    setSizes((previous) => {
      const next = new Map(previous);
      for (const [id, size] of measured) next.set(id, size);
      return next;
    });
  }, []);
  const shown = useMemo(
    () =>
      nodes.map((node) => {
        const size = sizes.get(node.id);
        return size ? { ...node, measured: size } : node;
      }),
    [nodes, sizes]
  );
  return { nodes: shown, onNodesChange };
}

/** How many columns the flow opens on: a long routing fitted whole is too small to read. */
const OPENING_COLUMNS = 4;

/**
 * Shows the start of the flow, every lane of its first columns, when boxes
 * come or go: not on every edit.
 */
function useFitOnChange(
  layout: MethodFlowLayout,
  padding: typeof FIT_PADDING | typeof FIT_PADDING_UNDER_TOOLBAR
) {
  const { fitView } = useReactFlow();
  const count = layout.nodes.length;
  const opening = useMemo(
    () =>
      layout.nodes
        .filter((node) => node.column < OPENING_COLUMNS)
        .map((node) => ({ id: node.id })),
    // oxlint-disable-next-line react/exhaustive-deps -- refit only when boxes come or go
    [count]
  );
  useEffect(() => {
    if (opening.length === 0) return;
    const timer = setTimeout(
      () => fitView({ nodes: opening, padding, maxZoom: 1 }),
      50
    );
    return () => clearTimeout(timer);
  }, [opening, fitView, padding]);
}

type MethodFlowProps = {
  onSelect: (key: RowKey) => void;
  onOpenChild: (childMethodId: string) => void;
  /** A see-through toolbar lies over the canvas's top edge: the controls and the fit keep clear of it. */
  underToolbar?: boolean;
};

function MethodFlowInner({
  onSelect,
  onOpenChild,
  underToolbar = false
}: MethodFlowProps) {
  const { t } = useLingui();
  const { fitView } = useReactFlow();
  const [params] = useSearchParams();
  const input = useFlowInput();
  const layout = useMemo(() => layoutMethodFlow(input), [input]);
  const warnings = useMemo(() => methodFlowWarnings(input), [input]);
  const { nodes, edges } = useMemo(
    () => toReactFlow(layout, warnings, { onSelect, onOpenChild }),
    [layout, warnings, onSelect, onOpenChild]
  );
  const measured = useMeasuredNodes(nodes);
  const padding = underToolbar ? FIT_PADDING_UNDER_TOOLBAR : FIT_PADDING;
  useFitOnChange(layout, padding);
  // A node with no click handler on the canvas gets no pointer events, so the
  // box click is handled here, and the buttons inside a box receive theirs.
  const onNodeClick = useCallback(
    (_event: MouseEvent, node: Node) => {
      const { node: flowNode } = node.data as FlowNodeData;
      if (flowNode.kind === "operation" && !flowNode.ghost)
        onSelect(flowNode.operation.key);
    },
    [onSelect]
  );

  const from = params.get("from");
  const back = from?.startsWith("/x/method/") ? from : null;

  if (nodes.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">
        <Trans>Add an operation to see its flow.</Trans>
      </div>
    );
  }

  return (
    <div className="relative min-h-0 flex-1">
      <ReactFlow
        nodes={measured.nodes}
        onNodesChange={measured.onNodesChange}
        edges={edges}
        nodeTypes={methodFlowNodeTypes}
        edgeTypes={methodFlowEdgeTypes}
        proOptions={proOptions}
        onNodeClick={onNodeClick}
        nodesDraggable={false}
        nodesConnectable={false}
        edgesFocusable={false}
        minZoom={0.02}
        maxZoom={2}
      >
        <Background gap={20} size={1} />
        <MiniMap
          nodeColor={miniMapColor}
          maskColor="hsl(var(--muted) / 0.6)"
          nodeStrokeWidth={3}
          pannable
          zoomable
          className="!bg-card !border-border max-md:!hidden"
        />
        <Panel
          position="top-left"
          className={cn("flex gap-2", underToolbar && "!top-12")}
        >
          {back && (
            <Link
              to={back}
              className="flex h-7 items-center gap-1.5 rounded-md border border-border bg-card px-2 text-xs font-medium hover:bg-accent/60"
            >
              <LuArrowLeft className="size-3.5" />
              <Trans>Back</Trans>
            </Link>
          )}
          <button
            type="button"
            onClick={() => fitView({ padding })}
            className="flex h-7 items-center gap-1.5 rounded-md border border-border bg-card px-2 text-xs font-medium hover:bg-accent/60"
            aria-label={t`Fit the flow in view`}
          >
            <LuMaximize className="size-3.5" />
            <Trans>Fit</Trans>
          </button>
        </Panel>
      </ReactFlow>
      <FlowLegend />
    </div>
  );
}

/** The routing as boxes and arrows: operations left to right, corrections and rework in lanes below. */
export function MethodFlow(props: MethodFlowProps) {
  return (
    <ReactFlowProvider>
      <MethodFlowInner {...props} />
    </ReactFlowProvider>
  );
}

function LegendRow({
  mark,
  children
}: {
  mark: ReactNode;
  children: ReactNode;
}) {
  return (
    <HStack spacing={3} className="items-center">
      <span className="grid w-8 shrink-0 place-items-center">{mark}</span>
      <span className="text-[0.8125rem] text-foreground">{children}</span>
    </HStack>
  );
}

function FlowLegend() {
  const { t } = useLingui();
  const line = "h-0 w-8 border-t-2 border-muted-foreground";
  return (
    <div className="absolute bottom-3 left-3 z-20">
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={t`Show legend`}
            className={cn(
              "flex size-8 items-center justify-center rounded-md transition-colors max-md:size-11",
              "border border-border bg-card/90 shadow-sm backdrop-blur",
              "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            )}
          >
            <LuInfo className="size-4" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          className="w-auto border-border p-3"
        >
          <Subheading variant="heavy" className="mb-2 block">
            <Trans>Flow</Trans>
          </Subheading>
          <VStack spacing={2}>
            <LegendRow mark={<span className={line} />}>
              <Trans>The next operation</Trans>
            </LegendRow>
            <LegendRow mark={<span className={cn(line, "border-dotted")} />}>
              <Trans>A path the floor chooses</Trans>
            </LegendRow>
            <LegendRow
              mark={
                <span className="size-4 rotate-45 rounded-sm border-2 border-foreground/70" />
              }
            >
              <Trans>A step result decides the path</Trans>
            </LegendRow>
            <LegendRow
              mark={
                <span className="h-4 w-7 rounded border border-dashed border-muted-foreground/60" />
              }
            >
              <Trans>A correction or rework operation</Trans>
            </LegendRow>
            <LegendRow
              mark={
                <span className="grid size-5 place-items-center rounded-full border border-foreground/50 text-[0.625rem] font-semibold">
                  &amp;
                </span>
              }
            >
              <Trans>Parallel operations join</Trans>
            </LegendRow>
          </VStack>
        </PopoverContent>
      </Popover>
    </div>
  );
}

// The review is read-only: a click on the flow does nothing.
const ignore = () => undefined;

/**
 * A review's change list, with the method's flow in a second tab. The flow is
 * read-only here: a click selects nothing and opens no child method.
 */
export function ChangesAndFlow({ children }: { children: ReactNode }) {
  return (
    // A review drawer's body aligns its children to the start, so the tabs
    // stretch themselves, and the flow panel keeps its height, not flex-1's.
    <Tabs
      defaultValue="changes"
      className="flex w-full flex-col gap-3 self-stretch"
    >
      <TabsList className="self-start">
        <TabsTrigger value="changes">
          <Trans>Changes</Trans>
        </TabsTrigger>
        <TabsTrigger value="flow">
          <Trans>Flow</Trans>
        </TabsTrigger>
      </TabsList>
      <TabsContent value="changes" className="mt-0">
        {children}
      </TabsContent>
      <TabsContent
        value="flow"
        className="mt-0 flex h-[60vh] flex-none flex-col rounded-lg border border-border"
      >
        <MethodFlow onSelect={ignore} onOpenChild={ignore} />
      </TabsContent>
    </Tabs>
  );
}
