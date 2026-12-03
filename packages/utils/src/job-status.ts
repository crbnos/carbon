// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { jobStatus } from "@carbon/database/lifecycle";

/** A job in one of these statuses is locked: no edits and no more time. */
export const JOB_LOCKED_STATUSES = jobStatus.sets.locked;

export function isJobLocked(status: string | null | undefined): boolean {
  return jobStatus.is("locked", status);
}
