// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { isJobLocked } from "@carbon/utils/job-status";

/** Why an operation cannot take machine time. */
export type MachineTimeRefusal = "Done" | "Canceled" | "Locked" | "Paused";

/**
 * Why an operation cannot take machine time, or null when it can: it is Done
 * or Canceled, its job is locked, or its job is Paused (a hold takes no new
 * time). The one rule for the sync, the assign write and the review's
 * suggestion cards. The sync reads Paused from the job's pause periods
 * instead, since it runs after the time it records.
 */
export function machineTimeRefusal(
  operationStatus: string | null | undefined,
  jobStatus: string | null | undefined
): MachineTimeRefusal | null {
  if (operationStatus === "Done" || operationStatus === "Canceled") {
    return operationStatus;
  }
  if (isJobLocked(jobStatus)) return "Locked";
  return jobStatus === "Paused" ? "Paused" : null;
}
