// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import type { WipMovement } from "~/modules/accounting/accounting.utils";

/** What each WIP movement is called on screen. */
export function useWipMovementLabels(): Record<WipMovement, string> {
  const { t } = useLingui();
  return useMemo(
    () => ({
      "Materials Issued": t`Materials Issued`,
      Labor: t`Labor`,
      Machine: t`Machine`,
      Overhead: t`Overhead`,
      "Outside Processing": t`Outside Processing`,
      "Received to Stock": t`Received to Stock`,
      "Transferred to Asset": t`Transferred to Asset`,
      Scrapped: t`Scrapped`,
      "Variance at Close": t`Variance at Close`,
      "Opening at Cutover": t`Opening at Cutover`,
      Other: t`Other`,
      "Not on a Job": t`Not on a Job`
    }),
    [t]
  );
}
