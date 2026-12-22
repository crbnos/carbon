// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { resolveConsolePinIn } from "@carbon/auth/console-pin.server";
import { consoleDeviceCompany } from "@carbon/auth/session.server";
import {
  isConsoleModeEnabledForCompany,
  verifyEmployeePin
} from "@carbon/ee/console.server";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import {
  enterConsoleModeHeaders,
  leaveConsoleModeHeaders
} from "#/services/console-mode.server";
import { verifyConsolePin } from "#/services/console-pin.server";
import {
  CONSOLE_TOGGLE_REFUSALS,
  type ConsoleToggleRefusal,
  consoleTogglePermission,
  enterConsoleRefusal,
  leaveConsoleRefusal
} from "#/services/console-toggle";
import { getDatabaseClient } from "#/services/database.server";

const log = getLogger("mes", "console-toggle");

// Every failure is `{ error }`, as a wrong PIN is (`useConsolePinAction`).
// Returned, never thrown: a thrown 403 would replace the whole shell with the error page.
const refuse = (refusal: ConsoleToggleRefusal) =>
  data({ error: CONSOLE_TOGGLE_REFUSALS[refusal] }, { status: 403 });

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const formData = await request.formData();
  const enabled = formData.get("consoleMode") === "true";

  // Both ways take Settings › People at Edit: the session user's to enter, the
  // person pinned in's to leave, or the station account's when nobody is
  // pinned in and the picker sends its PIN.
  const { client, companyId, sessionUserId, userId, consoleMode } =
    await authorize(request, consoleTogglePermission, {
      allowUnpinnedConsole: true
    });

  if (enabled) {
    const refusal = enterConsoleRefusal({
      companyId,
      terminalOf: await consoleDeviceCompany(request),
      stationHasPin: (
        await verifyEmployeePin(getDatabaseClient(), {
          employeeId: sessionUserId,
          companyId
        })
      ).hasPin
    });
    if (refusal) return refuse(refusal);

    // Only allow enabling if the company has console mode turned on AND is
    // entitled to it — the flag outlives a lapsed entitlement. An unreadable
    // setting (`null`) refuses too.
    if (!(await isConsoleModeEnabledForCompany(client, companyId))) {
      return refuse("notEnabled");
    }
  } else {
    const pinnedIn =
      consoleMode &&
      (await resolveConsolePinIn(request, companyId, sessionUserId)) !== null;
    let actingUserId: string | null = pinnedIn ? userId : null;

    // The picker's "Exit console mode": nobody is pinned in, so the station
    // account's own PIN says it is the one leaving.
    const pin = formData.get("pin");
    if (!pinnedIn && consoleMode && typeof pin === "string" && pin) {
      const checked = await verifyConsolePin(request, {
        companyId,
        sessionUserId,
        userId: sessionUserId,
        pin
      });
      if (!checked.ok) {
        return data({ error: checked.error }, { status: checked.status });
      }
      actingUserId = sessionUserId;
    }

    const refusal = leaveConsoleRefusal({
      consoleMode,
      sessionUserId,
      actingUserId
    });
    if (refusal) return refuse(refusal);
    log.info("Console mode left", {
      companyId,
      userId: sessionUserId,
      byPin: !pinnedIn
    });
  }

  const headers = enabled
    ? await enterConsoleModeHeaders(request, companyId)
    : await leaveConsoleModeHeaders(request, companyId);

  // Return data (not a redirect) so the caller's fetcher auto-revalidates the
  // layout loader and `consoleMode` flips — mirroring the dark-mode toggle in
  // root.tsx. A fetcher redirect to the current route did not reliably refresh
  // the loader, so toggling console mode appeared to do nothing.
  return data({ success: true }, { headers });
}
