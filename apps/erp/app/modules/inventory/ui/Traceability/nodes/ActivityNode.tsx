// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn } from "@carbon/react";
import { Handle, type NodeProps, Position, useStore } from "@xyflow/react";
import { memo } from "react";
import {
  NODE_RADIUS,
  NODE_SIZE
} from "~/modules/inventory/ui/Traceability/constants";
import {
  ACTIVITY_KIND_META,
  activityKindFor
} from "~/modules/inventory/ui/Traceability/metadata";
import {
  type ActivityNodeData,
  formatQuantity
} from "~/modules/inventory/ui/Traceability/utils";

type Props = NodeProps & {
  data: ActivityNodeData & {
    selected?: boolean;
    isRoot?: boolean;
  };
};

function ActivityNodeImpl({
  data,
  selected,
  sourcePosition,
  targetPosition
}: Props) {
  const activity = data.activity;
  const kind = activityKindFor(activity.type);
  const meta = ACTIVITY_KIND_META[kind];
  const Icon = meta.icon;
  const label = activity.type ?? meta.label;

  const zoomedIn = useStore((s) => s.transform[2] > 0.5);
  const showLabel = zoomedIn || data.isRoot || selected;

  const half = NODE_RADIUS;
  const size = NODE_SIZE;
  const iconSize = 18;

  return (
    <div
      className={cn("relative", data.dimmed && "opacity-15")}
      style={{ width: size, height: size, zIndex: 10 }}
    >
      <Handle
        type="target"
        position={targetPosition ?? Position.Top}
        className="!opacity-0 !pointer-events-none !top-1/2 !left-1/2 !-translate-x-1/2 !-translate-y-1/2 !w-1 !h-1 !min-w-0 !min-h-0 !border-0"
      />
      <Handle
        type="source"
        position={sourcePosition ?? Position.Bottom}
        className="!opacity-0 !pointer-events-none !top-1/2 !left-1/2 !-translate-x-1/2 !-translate-y-1/2 !w-1 !h-1 !min-w-0 !min-h-0 !border-0"
      />
      <svg
        width={size}
        height={size}
        className="absolute inset-0 overflow-visible"
        aria-hidden
      >
        {(selected || data.isRoot) && (
          <rect
            x={-7}
            y={-7}
            width={size + 14}
            height={size + 14}
            rx={8}
            fill={meta.color}
            opacity={0.2}
            transform={`rotate(45 ${half} ${half})`}
          />
        )}
        <rect
          x={0}
          y={0}
          width={size}
          height={size}
          rx={5}
          fill={meta.color}
          stroke={
            selected || data.isRoot ? "hsl(var(--foreground))" : "transparent"
          }
          strokeWidth={selected || data.isRoot ? 2 : 0}
          transform={`rotate(45 ${half} ${half})`}
        />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center pointer-events-none text-white drop-shadow-sm">
        <Icon style={{ width: iconSize, height: iconSize }} />
      </div>
      {data.movementQuantity != null && (
        <div
          className="absolute -top-1 -right-1 rounded-full bg-card border border-border text-[0.5625rem] tabular-nums px-1 leading-tight pointer-events-none"
          title={`Quantity moved: ${data.movementQuantity}`}
        >
          {formatQuantity(data.movementQuantity)}
        </div>
      )}
      {showLabel && (
        <div
          className={cn(
            "absolute left-1/2 -translate-x-1/2 whitespace-nowrap pointer-events-none select-none",
            data.isRoot || selected
              ? "text-foreground"
              : "text-muted-foreground"
          )}
          style={{ top: size + 8 }}
        >
          <span
            className={cn(
              "text-[0.6875rem] tracking-tight px-1.5 py-px rounded bg-background",
              (data.isRoot || selected) && "font-medium"
            )}
          >
            {label}
          </span>
        </div>
      )}
    </div>
  );
}

export const ActivityNode = memo(ActivityNodeImpl);
