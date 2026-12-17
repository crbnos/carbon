// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { NextJobBlock } from "@carbon/lib/production/next-job";
import { Alert, AlertDescription, AlertTitle } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { LuListStart } from "react-icons/lu";

/**
 * Shown while the company requires the next job and this is not the work
 * center's next one: the timer Start refuses it, so Start is disabled. The
 * operator can still read the job.
 */
export function NextJobWarning({ block }: { block: NextJobBlock }) {
  const { t } = useLingui();
  const { nextJob, workCenterName } = block;
  return (
    <Alert variant="destructive">
      <LuListStart className="size-4" />
      <AlertTitle>{t`This isn't the next job`}</AlertTitle>
      <AlertDescription>
        {t`${nextJob} is next on ${workCenterName}. Start that job first, or ask a supervisor to change the order.`}
      </AlertDescription>
    </Alert>
  );
}
