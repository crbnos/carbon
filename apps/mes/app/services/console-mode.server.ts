// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { clearConsolePinIn } from "@carbon/auth/console-pin.server";
import {
  clearConsoleDevice,
  destroyAuthSession,
  setConsoleDevice,
  updateSessionConsole
} from "@carbon/auth/session.server";

/**
 * The cookies that turn console mode on for this browser: the session's
 * console flag, the device cookie that makes the browser a terminal (every
 * later session here starts in console mode, until the station leaves it), and
 * a cleared pin-in, so the terminal starts with nobody pinned in.
 */
export async function enterConsoleModeHeaders(
  request: Request,
  companyId: string
): Promise<Headers> {
  const headers = new Headers();
  headers.append("Set-Cookie", await updateSessionConsole(request, companyId));
  headers.append("Set-Cookie", await setConsoleDevice(companyId));
  headers.append("Set-Cookie", await clearConsolePinIn(companyId));
  return headers;
}

/** The cookies that turn console mode off: the session's flag, the device cookie and the pin-in. */
export async function leaveConsoleModeHeaders(
  request: Request,
  companyId: string
): Promise<Headers> {
  const headers = new Headers();
  headers.append("Set-Cookie", await updateSessionConsole(request, undefined));
  headers.append("Set-Cookie", await clearConsoleDevice());
  headers.append("Set-Cookie", await clearConsolePinIn(companyId));
  return headers;
}

/**
 * Signs the browser out and forgets that it is a terminal, so the next sign-in
 * starts outside console mode. The pin-ins go with the session
 * (`destroyAuthSession`).
 */
export async function forgetTerminalResponse(
  request: Request
): Promise<Response> {
  const response = await destroyAuthSession(request);
  response.headers.append("Set-Cookie", await clearConsoleDevice());
  return response;
}
