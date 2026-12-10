// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ReactNode } from "react";
import { AbilityWarning } from "#/components/AbilityWarning";
import { MachineBusyWarning } from "#/components/MachineBusyWarning";
import { MaintenanceBlockWarning } from "#/components/MaintenanceBlockWarning";
import { NextJobWarning } from "#/components/NextJobWarning";
import { StepOrderWarning } from "#/components/StepOrderWarning";
import type { StartGates } from "#/utils/startGates";

/** One banner per gate that holds, each in a wrapper with the screen's own spacing. */
export function StartGateBanners({
  gates,
  className
}: {
  gates: StartGates;
  className: string;
}) {
  const banner = (content: ReactNode) => (
    <div className={className}>{content}</div>
  );
  return (
    <>
      {gates.ability && banner(<AbilityWarning warning={gates.ability} />)}
      {gates.stepOrder &&
        banner(<StepOrderWarning warning={gates.stepOrder} />)}
      {gates.maintenance &&
        banner(<MaintenanceBlockWarning block={gates.maintenance} />)}
      {gates.nextJob && banner(<NextJobWarning block={gates.nextJob} />)}
      {gates.machineBusy &&
        banner(<MachineBusyWarning occupant={gates.machineBusy} />)}
    </>
  );
}
