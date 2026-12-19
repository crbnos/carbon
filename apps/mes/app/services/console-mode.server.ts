// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { clearConsolePinIn } from "@carbon/auth/console-pin.server";
import {
  clearConsoleDevice,
  setConsoleDevice,
  updateSessionConsole
} from "@carbon/auth/session.server";

/**
 * The cookies that turn console mode on or off for this browser: the session's
 * console flag, the device cookie that makes the browser a terminal (every later
 * session here starts in console mode, until the station leaves it), and a
 * cleared pin-in, so either way the terminal starts with nobody pinned in.
 * `console.toggle` and the picker's "Exit console mode" (`console.pin-in`)
 * both set them.
 */
export async function consoleModeHeaders(
  request: Request,
  companyId: string,
  on: boolean
): Promise<Headers> {
  const headers = new Headers();
  headers.append(
    "Set-Cookie",
    await updateSessionConsole(request, on ? companyId : undefined)
  );
  headers.append(
    "Set-Cookie",
    on ? await setConsoleDevice(companyId) : await clearConsoleDevice()
  );
  headers.append("Set-Cookie", await clearConsolePinIn(companyId));
  return headers;
}
