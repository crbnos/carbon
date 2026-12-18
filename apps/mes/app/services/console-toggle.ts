// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Caller } from "@carbon/auth/auth.server";

/** The page that turns console mode on or off, both ways. */
export const consoleToggleGate = { "settings.people": "Edit" } as const;

/** Entering needs the station's own PIN (the only way back out) and a browser that is
 * not already another company's terminal (`terminalOf`, the device cookie). */
export type ConsoleToggle =
  | { leaving: true }
  | { leaving: false; stationHasPin: boolean; terminalOf: string | null };

/**
 * Marks the station account's pin-in that the picker's "Exit console mode" posts
 * before it leaves; `console.pin-in` ignores it. The shell does not reload after that
 * pin-in: a reload would close the picker before it posts the leave.
 */
export const leaveAfterPinIn = { name: "then", value: "leaveConsole" } as const;

/**
 * Marks the picker's "Sign out of this terminal": `logout` also forgets that
 * the browser is a terminal, so getting back in needs a full sign-in, which
 * starts outside console mode. A station with no PIN to leave by gets out this way.
 */
export const forgetTerminal = {
  name: "forgetTerminal",
  value: "true"
} as const;

/** Why console.toggle refused, as a stable code the switch words (`useConsoleToggleRefusalText`). */
export type ConsoleToggleRefusal =
  | "otherTerminal"
  | "noPin"
  | "notStation"
  | "notEnabled"
  | "unavailable";

/**
 * Why console mode may not be turned on or off (`null` when it may), once
 * `authorize` passed `consoleToggleGate`. Leaving hands the browser to the
 * station account, so only that account, pinned in itself, may leave.
 */
export function consoleToggleRefusal(
  caller: Pick<Caller, "companyId" | "sessionUserId" | "consoleMode"> & {
    /** Who acts: the pinned operator in console mode, `null` when nobody is pinned in. */
    userId: string | null;
  },
  toggle: ConsoleToggle
): ConsoleToggleRefusal | null {
  if (!toggle.leaving) {
    if (toggle.terminalOf !== null && toggle.terminalOf !== caller.companyId) {
      return "otherTerminal";
    }
    return toggle.stationHasPin ? null : "noPin";
  }
  // Outside console mode the device cookie that leaving clears could be another company's terminal.
  if (!caller.consoleMode || caller.userId !== caller.sessionUserId) {
    return "notStation";
  }
  return null;
}
