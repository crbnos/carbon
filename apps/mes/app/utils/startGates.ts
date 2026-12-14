// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { StartGates } from "@carbon/lib/production/start-gates";

export type { StartGates };

export type WorkType = "Setup" | "Labor" | "Machine";

/** The timer Start of this work type is refused, so the screen disables it. Pausing still works. */
export function startBlocked(gates: StartGates, workType: WorkType): boolean {
  return (
    gates.jobPaused ||
    gates.ability?.policy === "Block" ||
    !!gates.maintenance ||
    gates.stepOrder?.policy === "Block" ||
    !!gates.nextJob ||
    (workType === "Machine" && !!gates.machineBusy)
  );
}

/** No gate stops an automatic Start; a step order Warn also stops it, since only a person can confirm. */
export function autoStartAllowed(gates: StartGates): boolean {
  return (
    !gates.jobPaused &&
    gates.ability?.policy !== "Block" &&
    !gates.maintenance &&
    !gates.stepOrder &&
    !gates.nextJob
  );
}

/** A timer form's fields, by input name; an empty value is not sent. */
export type TimerFields = Record<string, string | undefined>;

/** The fields with a value, as a timer form posts them. */
export function presentFields(fields: TimerFields): [string, string][] {
  return Object.entries(fields).filter((entry): entry is [string, string] =>
    Boolean(entry[1])
  );
}
