// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useFieldOfForm } from "@carbon/form";
import { useCallback } from "react";
import { workCenterForProcess } from "~/modules/shared/shared.utils";

type ProcessWorkCenter = { id: string; locationId: string | null };

/**
 * Applies `workCenterForProcess` to an operation form's `workCenterId` field
 * once a process change has read the new process's work centers, and returns
 * the value it wrote. The user can pick a work center while those reads run,
 * so it decides from the value in the field when it writes, not the one the
 * process change started with.
 */
export function useProcessWorkCenter(formId: string) {
  const workCenterId = useFieldOfForm<string | undefined>(
    formId,
    "workCenterId"
  );

  const keepForProcess = useCallback(
    (processWorkCenters: ProcessWorkCenter[], locationId?: string | null) => {
      const next = workCenterForProcess({
        workCenterId: workCenterId.get(),
        processWorkCenters,
        locationId
      });
      workCenterId.set(next);
      return next;
    },
    [workCenterId]
  );

  return keepForProcess;
}
