// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Plural, useLingui } from "@lingui/react/macro";
import {
  BaseEdge,
  EdgeLabelRenderer,
  type EdgeProps,
  type EdgeTypes,
  getSmoothStepPath
} from "@xyflow/react";
import { memo, type ReactNode } from "react";
import { inspectionFailedResult } from "../../items.models";
import type { FlowEdge, FlowEdgeLabel } from "./flow-layout";

export type FlowEdgeData = Pick<FlowEdge, "kind" | "label"> & {
  /** For an arrow from a decision point down to a lane: the y of the gap under the main line. */
  channelY?: number;
};

const CORNER = 8;
const LEAD_IN = 24;

/**
 * Down from a decision point into the gap under the main line, along it, then
 * down beside the lane and into its first box. A plain step path turns just
 * under the decision point, so it runs behind the box it follows.
 */
function channelPath(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  channelY: number
): [string, number, number] {
  const laneX = targetX - LEAD_IN;
  const left = laneX < sourceX ? -1 : 1;
  const r = CORNER;
  const path = [
    `M ${sourceX} ${sourceY}`,
    `L ${sourceX} ${channelY - r}`,
    `Q ${sourceX} ${channelY} ${sourceX + left * r} ${channelY}`,
    `L ${laneX - left * r} ${channelY}`,
    `Q ${laneX} ${channelY} ${laneX} ${channelY + r}`,
    `L ${laneX} ${targetY - r}`,
    `Q ${laneX} ${targetY} ${laneX + r} ${targetY}`,
    `L ${targetX} ${targetY}`
  ].join(" ");
  // The label sits beside its own lane, so two results never share one spot.
  return [path, laneX, (channelY + targetY) / 2];
}

/** The words on an arrow, in the user's language. */
function useFlowEdgeLabel(): (label: FlowEdgeLabel) => ReactNode {
  const { t } = useLingui();
  return (label) => {
    if ("result" in label) {
      // An Inspection step maps its fail, stored as a fixed English value.
      if (label.result === "list")
        return label.value === inspectionFailedResult ? t`Failed` : label.value;
      return label.result === "below" ? t`Below minimum` : t`Above maximum`;
    }
    if ("other" in label) return t`Other results`;
    if ("reinspect" in label) {
      const count = label.reinspect;
      return count === null
        ? t`Re-inspect, no limit`
        : t`Re-inspect, max ${count}`;
    }
    if ("continue" in label) return t`Continue`;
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
}

// The line style carries the meaning, so it reads in light and dark themes.
const DOTTED = new Set<FlowEdge["kind"]>(["exit", "reject"]);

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
  const [path, labelX, labelY] =
    d.channelY !== undefined && targetY > d.channelY + CORNER
      ? channelPath(sourceX, sourceY, targetX, targetY, d.channelY)
      : getSmoothStepPath({
          sourceX,
          sourceY,
          sourcePosition,
          targetX,
          targetY,
          targetPosition,
          borderRadius: 10,
          offset: d.kind === "return" ? 36 : 20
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
          <div
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: "none",
              zIndex: 1000
            }}
            className="max-w-40 truncate rounded-full border border-border bg-background px-2 py-0.5 text-[0.6875rem] font-medium leading-none text-foreground"
          >
            {labelOf(d.label)}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const methodFlowEdgeTypes: EdgeTypes = {
  flow: memo(FlowArrowImpl)
};
