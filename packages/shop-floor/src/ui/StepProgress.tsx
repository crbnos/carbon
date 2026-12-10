// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { BarProgress, cn } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { InstructionStep } from "../types";
import { useInstructions } from "./context";

/** How many of the steps the shown record set has recorded: a bar and "X of N completed". */
export function StepProgress({
  steps,
  className
}: {
  steps: InstructionStep[];
  className?: string;
}) {
  const { t } = useLingui();
  const {
    state: { records }
  } = useInstructions();
  const total = steps.length;
  let completed = 0;
  for (const step of steps) if (records.has(step.id)) completed++;

  return (
    <div
      className={cn(
        "flex min-w-0 max-w-full flex-col justify-center items-end gap-1",
        className
      )}
    >
      <BarProgress
        className="w-40 max-w-full"
        label={t`Steps`}
        progress={total > 0 ? (completed / total) * 100 : 0}
      />
      <span className="text-xs text-muted-foreground">
        <Trans>
          {completed} of {total} completed
        </Trans>
      </span>
    </div>
  );
}
