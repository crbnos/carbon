// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { clearConsolePinIn } from "@carbon/auth/console-pin.server";
import {
  clearConsoleDevice,
  consoleDeviceCompany,
  setConsoleDevice,
  updateSessionConsole
} from "@carbon/auth/session.server";
import {
  CONSOLE_MODE_NEEDS_SECRET,
  isConsoleModeAvailable,
  isConsoleModeEnabledForCompany,
  verifyEmployeePin
} from "@carbon/ee/console.server";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import {
  consoleToggleActor,
  consoleToggleGate,
  consoleToggleRefusal
} from "#/services/console-toggle";
import { getDatabaseClient } from "#/services/database.server";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const formData = await request.formData();
  const enabled = formData.get("consoleMode") === "true";

  // Both ways take Settings › People at Edit: the session user's to enter, the
  // pinned operator's to leave (nobody pinned in gets the PIN pad).
  const caller = await authorize(request, consoleToggleGate);
  const { client, companyId } = caller;

  const refusal = consoleToggleRefusal(
    consoleToggleActor(caller),
    enabled
      ? {
          leaving: false,
          stationHasPin: (
            await verifyEmployeePin(getDatabaseClient(), {
              employeeId: caller.sessionUserId,
              companyId
            })
          ).hasPin,
          terminalOf: await consoleDeviceCompany(request)
        }
      : { leaving: true }
  );
  if (refusal) throw new Response(refusal, { status: 403 });

  // Only allow enabling if the company has console mode turned on AND is
  // entitled to it — the flag outlives a lapsed entitlement. An unreadable
  // setting (`null`) refuses too.
  if (enabled && !(await isConsoleModeEnabledForCompany(client, companyId))) {
    throw new Response("Console mode is not enabled", { status: 403 });
  }

  // Without the secret no pinned operator could act: refuse before the terminal is locked.
  if (enabled && !isConsoleModeAvailable()) {
    throw new Response(CONSOLE_MODE_NEEDS_SECRET, { status: 403 });
  }

  const headers = new Headers();
  headers.append(
    "Set-Cookie",
    await updateSessionConsole(request, enabled ? companyId : undefined)
  );
  // The browser itself is the terminal: every later session here starts in
  // console mode, until the station leaves it.
  headers.append(
    "Set-Cookie",
    enabled ? await setConsoleDevice(companyId) : await clearConsoleDevice()
  );

  // Either way the terminal starts with nobody pinned in: a pin cookie left
  // from an earlier console session must not carry over.
  headers.append("Set-Cookie", await clearConsolePinIn(companyId));

  // Return data (not a redirect) so the caller's fetcher auto-revalidates the
  // layout loader and `consoleMode` flips — mirroring the dark-mode toggle in
  // root.tsx. A fetcher redirect to the current route did not reliably refresh
  // the loader, so toggling console mode appeared to do nothing.
  return data({ success: true }, { headers });
}
