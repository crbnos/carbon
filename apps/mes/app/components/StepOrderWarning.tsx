// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { StepOrderShortfall } from "@carbon/lib/production/step-order";
import { Alert, AlertDescription, AlertTitle } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { LuListOrdered } from "react-icons/lu";

/** Shown while an operation's earlier steps are not finished. Under Block the timer Start refuses it, so Start is disabled. */
export function StepOrderWarning({ warning }: { warning: StepOrderShortfall }) {
  const { t } = useLingui();
  const steps = warning.steps.join(", ");
  const isBlocked = warning.policy === "Block";
  return (
    <Alert variant={isBlocked ? "destructive" : "warning"}>
      <LuListOrdered className="size-4" />
      <AlertTitle>{t`Earlier steps are not finished`}</AlertTitle>
      <AlertDescription>
        {isBlocked
          ? t`Finish these first: ${steps}`
          : t`Not finished: ${steps}. You can still start, after you confirm.`}
      </AlertDescription>
    </Alert>
  );
}
