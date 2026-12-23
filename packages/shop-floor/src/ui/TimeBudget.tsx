// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn } from "@carbon/react";
import { formatDurationMilliseconds } from "@carbon/utils/duration";
import { useLingui } from "@lingui/react/macro";
import type { TimedEvent } from "../eventTime";
import { useEventTotals } from "./useEventTotals";

/**
 * Time against standard per work type, inline in the step strip; hidden
 * below `op-md`. The live tick stays inside this component, so the
 * per-second re-render never reaches the screen (it would disrupt an open
 * record window's number entry).
 */
export function TimeBudget({
  events,
  setupDuration,
  laborDuration,
  machineDuration
}: {
  events: TimedEvent[];
  setupDuration: number;
  laborDuration: number;
  machineDuration: number;
}) {
  const { t } = useLingui();
  const progress = useEventTotals(events);
  const rows = [
    { label: t`Setup`, elapsed: progress.setup, total: setupDuration },
    { label: t`Labor`, elapsed: progress.labor, total: laborDuration },
    { label: t`Machine`, elapsed: progress.machine, total: machineDuration }
  ].filter((r) => r.total > 0);
  if (rows.length === 0) return null;
  return (
    <span className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground op-max-md:hidden">
      {rows.map((r) => (
        <span key={r.label} className="whitespace-nowrap">
          {r.label}{" "}
          <span
            className={cn(
              "font-mono tabular-nums",
              r.elapsed > r.total ? "text-red-500" : "text-foreground"
            )}
          >
            {formatDurationMilliseconds(r.elapsed, { style: "short" })}
          </span>
          {" / "}
          {formatDurationMilliseconds(r.total, { style: "short" })}
        </span>
      ))}
    </span>
  );
}
