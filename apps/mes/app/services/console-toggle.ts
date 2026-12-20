// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";

/** The page that turns console mode on or off, both ways. */
export const consoleTogglePermission = Permissions.Settings.People.Edit;

/**
 * Marks the picker's "Sign out of this terminal": `logout` also forgets that
 * the browser is a terminal, so getting back in needs a full sign-in, which
 * starts outside console mode. A station with no PIN to leave by gets out this way.
 */
export const forgetTerminal = {
  name: "forgetTerminal",
  value: "true"
} as const;

/** Why console mode may not be turned on. */
export type EnterConsoleRefusal = "otherTerminal" | "noPin";

/** Why console mode may not be left. */
export type LeaveConsoleRefusal = "notStation";

/** Why console.toggle refused. */
export type ConsoleToggleRefusal =
  | EnterConsoleRefusal
  | LeaveConsoleRefusal
  | "notEnabled";

/** What console.toggle answers for each refusal, as it answers a wrong PIN. */
export const CONSOLE_TOGGLE_REFUSALS: Record<ConsoleToggleRefusal, string> = {
  otherTerminal: "This browser is a console terminal for another company.",
  noPin: "Set your console PIN in the ERP before you turn on console mode.",
  notStation: "Pin in as the station account to leave console mode.",
  notEnabled: "Console mode is not turned on for this company."
};

/**
 * Why this browser may not become a terminal (`null` when it may), once
 * `authorize` passed `consoleTogglePermission`. The station's own PIN is the
 * only way back out, and a browser is one company's terminal at a time.
 */
export function enterConsoleRefusal({
  companyId,
  terminalOf,
  stationHasPin
}: {
  companyId: string;
  /** The company this browser is already a terminal of (the device cookie), or `null`. */
  terminalOf: string | null;
  stationHasPin: boolean;
}): EnterConsoleRefusal | null {
  if (terminalOf !== null && terminalOf !== companyId) return "otherTerminal";
  return stationHasPin ? null : "noPin";
}

/**
 * Why console mode may not be left (`null` when it may), once `authorize`
 * passed `consoleTogglePermission`. Leaving hands the browser to the station
 * account, so only that account may leave: pinned in itself, or by its own PIN.
 */
export function leaveConsoleRefusal({
  consoleMode,
  sessionUserId,
  actingUserId
}: {
  consoleMode: boolean;
  sessionUserId: string;
  /** Who leaves: the person pinned in, or the station after its PIN checked; `null` for nobody. */
  actingUserId: string | null;
}): LeaveConsoleRefusal | null {
  // Outside console mode the device cookie that leaving clears could be another company's terminal.
  if (!consoleMode || actingUserId !== sessionUserId) return "notStation";
  return null;
}
