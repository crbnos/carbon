// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ReactNode } from "react";
import { AbilityWarning } from "#/components/AbilityWarning";
import { JobPausedWarning } from "#/components/JobPausedWarning";
import { MachineBusyWarning } from "#/components/MachineBusyWarning";
import { MaintenanceBlockWarning } from "#/components/MaintenanceBlockWarning";
import { NextJobWarning } from "#/components/NextJobWarning";
import { StepOrderWarning } from "#/components/StepOrderWarning";
import type { StartGates } from "#/utils/startGates";

/**
 * One banner per gate that holds, each in a wrapper with the screen's own spacing.
 *
 * @param runsMachine - The screen offers a Machine timer; a busy machine holds back nothing else.
 */
export function StartGateBanners({
  gates,
  runsMachine,
  className
}: {
  gates: StartGates;
  runsMachine: boolean;
  className: string;
}) {
  const banner = (content: ReactNode) => (
    <div className={className}>{content}</div>
  );
  return (
    <>
      {gates.jobPaused && banner(<JobPausedWarning />)}
      {gates.ability && banner(<AbilityWarning warning={gates.ability} />)}
      {gates.stepOrder &&
        banner(<StepOrderWarning warning={gates.stepOrder} />)}
      {gates.maintenance &&
        banner(<MaintenanceBlockWarning block={gates.maintenance} />)}
      {gates.nextJob && banner(<NextJobWarning block={gates.nextJob} />)}
      {runsMachine &&
        gates.machineBusy &&
        banner(<MachineBusyWarning occupant={gates.machineBusy} />)}
    </>
  );
}
