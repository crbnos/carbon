// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MachineOccupant } from "@carbon/lib/production/occupancy";
import { Alert, AlertTitle } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { LuCog } from "react-icons/lu";

/**
 * Shown while a one-job work center runs another job's machine time: the timer
 * Start refuses a Machine start, so the view disables it. Setup, Labor and
 * Pause still work.
 */
export function MachineBusyWarning({
  occupant
}: {
  occupant: MachineOccupant;
}) {
  const { t } = useLingui();
  const job = occupant.jobReadableId ?? t`another job`;
  const name = occupant.employeeName ?? t`another operator`;
  return (
    <Alert variant="warning">
      <LuCog className="size-4" />
      <AlertTitle>
        {occupant.isSensor
          ? t`Machine busy with ${job}, running from the machine sensor`
          : t`Machine busy with ${job}, started by ${name}`}
      </AlertTitle>
    </Alert>
  );
}
