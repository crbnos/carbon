// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Permission } from "@carbon/auth";
import type { Caller } from "@carbon/auth/auth.server";
import { holdsGate } from "@carbon/database/access";

/** The page that turns console mode on or off, both ways. */
export const consoleToggleGate = { "settings.people": "Edit" } as const;

/** Who asks to toggle, in the shape of the MES `userContext` (`types/index.ts`). */
export type ConsoleToggleActor = {
  companyId: string;
  sessionUserId: string;
  consoleMode: boolean;
  /** The acting user's grants: the pinned operator's in console mode, else the session user's. */
  permissions: Record<string, Permission>;
  pinnedInUser: { userId: string } | null;
};

/**
 * An `authorize` result as the actor. Only for a gate without `consoleUnpinned`:
 * there a console terminal always has someone pinned in, and `userId` is them.
 */
export function consoleToggleActor(
  caller: Pick<
    Caller,
    "companyId" | "userId" | "sessionUserId" | "consoleMode" | "permissions"
  >
): ConsoleToggleActor {
  return {
    companyId: caller.companyId,
    sessionUserId: caller.sessionUserId,
    consoleMode: caller.consoleMode,
    permissions: caller.permissions,
    pinnedInUser: caller.consoleMode ? { userId: caller.userId } : null
  };
}

/** Entering needs the station's own PIN (the only way back out) and a browser that is
 * not already another company's terminal (`terminalOf`, the device cookie). */
export type ConsoleToggle =
  | { leaving: true }
  | { leaving: false; stationHasPin: boolean; terminalOf: string | null };

// Why console mode may not be turned on or off (`null` when it may). Leaving hands the
// browser to the station account, so only that account, pinned in itself, may leave.
export function consoleToggleRefusal(
  actor: ConsoleToggleActor,
  toggle: ConsoleToggle
): string | null {
  if (!holdsGate(actor.permissions, consoleToggleGate, actor.companyId)) {
    return "Turning console mode on or off needs Settings › People at Edit.";
  }
  if (!toggle.leaving) {
    if (toggle.terminalOf !== null && toggle.terminalOf !== actor.companyId) {
      return "This browser is a console terminal for another company.";
    }
    return toggle.stationHasPin
      ? null
      : "Set your console PIN in the ERP before you turn on console mode.";
  }
  // Only a console session has someone pinned in. From any other, the device
  // cookie that leaving clears could be another company's terminal.
  if (actor.pinnedInUser?.userId !== actor.sessionUserId) {
    return "Pin in as the station account to leave console mode.";
  }
  return null;
}
