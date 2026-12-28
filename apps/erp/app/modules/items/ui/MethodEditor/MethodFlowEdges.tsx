// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Tooltip, TooltipContent, TooltipTrigger } from "@carbon/react";
import { Plural, useLingui } from "@lingui/react/macro";
import {
  BaseEdge,
  EdgeLabelRenderer,
  type EdgeProps,
  type EdgeTypes,
  getSmoothStepPath
} from "@xyflow/react";
import { Fragment, memo, type ReactNode } from "react";
import { inspectionFailedResult } from "~/modules/items/items.models";
import type { FlowEdge, FlowEdgeLabel } from "./flow-layout";

/**
 * How an arrow runs, so paths never share a line:
 * - `trunk`: a decision drops straight down beside its correction cards, then
 *   turns left into each card's side.
 * - `side`: a stacked card returns up the column's left edge.
 * - `under`: a card that continues runs under itself, then up into the next
 *   operation's input.
 * - `back`: a card that goes back to an earlier operation drops to its own
 *   channel below every lane, runs left along it, then rises at `riseX` into
 *   the operation's bottom, clear of the cards under it. A card with another
 *   under it leaves from its left side and drops at `dropX`, past that card.
 *   With `around`, it rises in the column's gutter instead (see `around`).
 * - `merge`: operations that run together meet at their join point: each
 *   runs level to under the point, then up or down into it.
 * - `split`: the join point fans out to the operations that run together:
 *   down or up from under the point, then level into each.
 * - `around`: a return into an operation with another stacked under it
 *   rises in the gutter left of the column, turns into the gap between the
 *   two, and enters the operation from below: never across the box under it.
 *   `step` sets several of them apart, the nearest card innermost.
 * Without one, xyflow's step path: a kit's `use` line arches over the
 * boxes, from its box's top to the top of each box that uses its parts.
 */
export type Around = { gutterX: number; nextTop: number; step: number };

export type FlowRoute =
  | { type: "trunk"; trunkX: number; channelY: number }
  | { type: "side"; riseX: number }
  | { type: "under"; enter: "left" | "below" }
  | {
      type: "back";
      channelY: number;
      riseX: number;
      dropX?: number;
      around?: Around;
    }
  | { type: "merge" }
  | { type: "split" }
  | ({ type: "around" } & Around);

export type FlowEdgeData = Pick<FlowEdge, "kind" | "label"> & {
  route?: FlowRoute;
};

const CORNER = 8;
/** Half a join point: `JoinNodeImpl` draws it 20px across. */
const JOIN_RADIUS = 10;

/** Where an `around` route turns into the gap, and where it enters the box. */
function aroundTurn(around: Around, tx: number, ty: number) {
  const gapY = (ty + around.nextTop) / 2 - around.step * 8;
  return { gapY, entryX: tx - around.step * 14 };
}

/** An orthogonal path through `points`, its corners rounded. */
function orthogonal(points: [number, number][]): string {
  const parts = [`M ${points[0]![0]} ${points[0]![1]}`];
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i - 1]!;
    const [x, y] = points[i]!;
    const [nx, ny] = points[i + 1]!;
    const into = Math.hypot(x - px, y - py);
    const out = Math.hypot(nx - x, ny - y);
    const r = Math.min(CORNER, into / 2, out / 2);
    if (r < 0.5) {
      parts.push(`L ${x} ${y}`);
      continue;
    }
    const ax = x - (Math.sign(x - px) * r || 0);
    const ay = y - (Math.sign(y - py) * r || 0);
    const bx = x + (Math.sign(nx - x) * r || 0);
    const by = y + (Math.sign(ny - y) * r || 0);
    parts.push(`L ${ax} ${ay}`, `Q ${x} ${y} ${bx} ${by}`);
  }
  const [lx, ly] = points.at(-1)!;
  parts.push(`L ${lx} ${ly}`);
  return parts.join(" ");
}

/** The path and where its label sits. */
function routed(
  route: FlowRoute,
  sx: number,
  sy: number,
  tx: number,
  ty: number
): [string, number, number] {
  switch (route.type) {
    case "trunk": {
      const { trunkX, channelY } = route;
      const points: [number, number][] =
        Math.abs(sx - trunkX) < 1
          ? [
              [sx, sy],
              [trunkX, ty],
              [tx, ty]
            ]
          : [
              [sx, sy],
              [sx, channelY],
              [trunkX, channelY],
              [trunkX, ty],
              [tx, ty]
            ];
      // On the trunk just above the turn: each card's result beside its card.
      return [orthogonal(points), trunkX, ty - 30];
    }
    case "side":
      return [
        orthogonal([
          [sx, sy],
          [route.riseX, sy],
          [route.riseX, ty]
        ]),
        route.riseX,
        (sy + ty) / 2
      ];
    case "back": {
      const { channelY, riseX, around } = route;
      const dropX = route.dropX ?? sx;
      const rise: [number, number][] = around
        ? (() => {
            const { gapY, entryX } = aroundTurn(around, tx, ty);
            return [
              [around.gutterX, channelY],
              [around.gutterX, gapY],
              [entryX, gapY],
              [entryX, ty]
            ];
          })()
        : [
            [riseX, channelY],
            [riseX, ty]
          ];
      return [
        orthogonal([
          [sx, sy],
          ...(dropX === sx ? [] : [[dropX, sy] as [number, number]]),
          [dropX, channelY],
          ...rise
        ]),
        // On the channel, toward its operation: clear of the drop.
        riseX + Math.max(90, (dropX - riseX) / 3),
        channelY
      ];
    }
    case "merge": {
      if (Math.abs(sy - ty) < 2)
        return [`M ${sx} ${sy} L ${tx} ${ty}`, (sx + tx) / 2, sy];
      const x = tx + JOIN_RADIUS;
      const end = sy > ty ? ty + JOIN_RADIUS : ty - JOIN_RADIUS;
      return [
        orthogonal([
          [sx, sy],
          [x, sy],
          [x, end]
        ]),
        (sx + x) / 2,
        sy
      ];
    }
    case "split": {
      if (Math.abs(sy - ty) < 2)
        return [`M ${sx} ${sy} L ${tx} ${ty}`, (sx + tx) / 2, sy];
      const x = sx - JOIN_RADIUS;
      const start = ty > sy ? sy + JOIN_RADIUS : sy - JOIN_RADIUS;
      return [
        orthogonal([
          [x, start],
          [x, ty],
          [tx, ty]
        ]),
        (x + tx) / 2,
        ty
      ];
    }
    case "around": {
      const { gapY, entryX } = aroundTurn(route, tx, ty);
      return [
        orthogonal([
          [sx, sy],
          [route.gutterX, sy],
          [route.gutterX, gapY],
          [entryX, gapY],
          [entryX, ty]
        ]),
        // In the gap between the two boxes, clear of both.
        (route.gutterX + entryX) / 2,
        gapY
      ];
    }
    case "under": {
      const below = sy + 18;
      // Into an operation's side under the main line, or up into an end.
      const riseX = route.enter === "left" ? tx - 22 : tx;
      return [
        orthogonal([
          [sx, sy],
          [sx, below],
          [riseX, below],
          [riseX, ty],
          [tx, ty]
        ]),
        riseX,
        (below + ty) / 2
      ];
    }
  }
}

/** The words on an arrow, in the user's language. */
export function useFlowEdgeLabel(): (label: FlowEdgeLabel) => ReactNode {
  const { t } = useLingui();
  const labelOf = (label: FlowEdgeLabel): ReactNode => {
    // Results of two kinds on one arrow, one after the other.
    if ("results" in label)
      return label.results.map((part, i) => (
        <Fragment key={JSON.stringify(part)}>
          {i > 0 && ", "}
          {labelOf(part)}
        </Fragment>
      ));
    if ("result" in label) {
      // An Inspection step maps its fail, stored as a fixed English value.
      if (label.result === "list")
        return label.value === inspectionFailedResult ? t`Failed` : label.value;
      return label.result === "below"
        ? t`Below minimum`
        : label.result === "above"
          ? t`Above maximum`
          : t`Outside the limits`;
    }
    if ("other" in label) return t`Other results`;
    if ("reinspect" in label) {
      const { reinspect: count, step } = label;
      if (step !== undefined)
        return count === null
          ? t`Re-inspect from step ${step}, no limit`
          : t`Re-inspect from step ${step}, max ${count}`;
      return count === null
        ? t`Re-inspect, no limit`
        : t`Re-inspect, max ${count}`;
    }
    if ("continue" in label) return t`Continue`;
    if ("back" in label) {
      const { label: op, step, attempts } = label.back;
      if (step !== undefined)
        return attempts === null
          ? t`Back to Op ${op} · Step ${step}, no limit`
          : t`Back to Op ${op} · Step ${step}, max ${attempts}`;
      return attempts === null
        ? t`Back to Op ${op}, no limit`
        : t`Back to Op ${op}, max ${attempts}`;
    }
    if ("attempts" in label)
      return (
        <Plural
          value={label.attempts}
          one="after # attempt"
          other="after # attempts"
        />
      );
    if ("reject" in label) return t`Reject or Partial`;
    return label.quantity;
  };
  return labelOf;
}

// The line style carries the meaning, so it reads in light and dark themes.
const DOTTED = new Set<FlowEdge["kind"]>(["exit", "reject", "use"]);

function FlowArrowImpl({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  data
}: EdgeProps) {
  const d = data as unknown as FlowEdgeData;
  const labelOf = useFlowEdgeLabel();
  const explain = useFlowEdgeExplanation();
  // Level ends: a straight line. A step path wants room to lead out and in,
  // and in the short gap before a decision point it doubles back on itself.
  // A kit's line runs top to top: level, it would run along the boxes' tops.
  const level =
    d.kind !== "use" && Math.abs(sourceY - targetY) < 2 && targetX > sourceX;
  const [path, labelX, labelY] = d.route
    ? routed(d.route, sourceX, sourceY, targetX, targetY)
    : level
      ? ([
          `M ${sourceX} ${sourceY} L ${targetX} ${targetY}`,
          (sourceX + targetX) / 2,
          sourceY
        ] as const)
      : getSmoothStepPath({
          sourceX,
          sourceY,
          sourcePosition,
          targetX,
          targetY,
          targetPosition,
          borderRadius: 10,
          offset: 20
        });
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        style={{
          stroke: "hsl(var(--muted-foreground))",
          strokeWidth: d.kind === "main" ? 1.5 : 1.25,
          strokeDasharray: DOTTED.has(d.kind) ? "2 4" : undefined,
          fill: "none"
        }}
      />
      {d.label && (
        <EdgeLabelRenderer>
          <Tooltip>
            <TooltipTrigger asChild>
              <div
                style={{
                  position: "absolute",
                  transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
                  pointerEvents: "all",
                  zIndex: 1000
                }}
                className="nodrag nopan max-w-48 cursor-default truncate rounded-full border border-border bg-background px-2 py-0.5 text-[0.6875rem] font-medium leading-none text-foreground"
              >
                {labelOf(d.label)}
              </div>
            </TooltipTrigger>
            <TooltipContent className="max-w-64">
              {explain(d.label)}
            </TooltipContent>
          </Tooltip>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

/** What an arrow means, for its label's tooltip. */
function useFlowEdgeExplanation(): (label: FlowEdgeLabel) => string {
  const { t } = useLingui();
  return (label) => {
    if ("result" in label || "results" in label)
      return t`Units with this result go to the correction it points to.`;
    if ("other" in label)
      return t`Every other result goes on to the next operation.`;
    if ("reinspect" in label) {
      const { reinspect: count, step } = label;
      if (step !== undefined)
        return count === null
          ? t`After the correction, the unit comes back here and runs step ${step} and every step after it again, with no limit.`
          : t`After the correction, the unit comes back here and runs step ${step} and every step after it again, at most ${count} times.`;
      return count === null
        ? t`After the correction, the unit comes back here to be checked again, with no limit.`
        : t`After the correction, the unit comes back here to be checked again, at most ${count} times.`;
    }
    if ("continue" in label)
      return t`After the correction, the unit goes on to the next operation without a second check.`;
    if ("back" in label) {
      const { label: op, step, attempts } = label.back;
      if (step !== undefined)
        return attempts === null
          ? t`After the correction, the unit goes back to step ${step} of Op ${op} and runs every step and operation from there again, up to the operation that sent it, with no limit.`
          : t`After the correction, the unit goes back to step ${step} of Op ${op} and runs every step and operation from there again, up to the operation that sent it, at most ${attempts} times.`;
      return attempts === null
        ? t`After the correction, the unit goes back to Op ${op} and runs every operation from there again, up to the one that sent it, with no limit.`
        : t`After the correction, the unit goes back to Op ${op} and runs every operation from there again, up to the one that sent it, at most ${attempts} times.`;
    }
    if ("attempts" in label) {
      const count = label.attempts;
      return t`When the correction has not fixed the unit after ${count} attempts, it leaves the loop: scrap it or raise a quality issue.`;
    }
    if ("reject" in label)
      return t`The inspection rejects a unit or part of a lot. The floor chooses rework or scrap.`;
    return t`How many units this rework sent back.`;
  };
}

export const methodFlowEdgeTypes: EdgeTypes = {
  flow: memo(FlowArrowImpl)
};
