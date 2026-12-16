// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Alert, AlertDescription, AlertTitle } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { LuCirclePause } from "react-icons/lu";

/**
 * Shown while the operation's job is paused: the timer Start refuses it, so
 * the view disables Start. A timer that is already running can still be paused.
 */
export function JobPausedWarning() {
  const { t } = useLingui();
  return (
    <Alert variant="destructive">
      <LuCirclePause className="size-4" />
      <AlertTitle>{t`This job is paused`}</AlertTitle>
      <AlertDescription>
        {t`No time can be logged on it until it's resumed.`}
      </AlertDescription>
    </Alert>
  );
}
