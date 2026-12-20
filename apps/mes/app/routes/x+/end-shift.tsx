// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { postingGate } from "@carbon/api/postings";
import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { clearConsolePinIn } from "@carbon/auth/console-pin.server";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import {
  endProductionEvents,
  postEndedProductionEvents
} from "#/services/operations.service";

const log = getLogger("mes");

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  // Ends every timer of the operator's, as a timer End does (`x+/idle-stop.tsx`).
  const { client, companyId, userId, consoleMode } = await authorize(
    request,
    postingGate("operation-timer", "End")
  );

  const ended = await endProductionEvents(client, {
    companyId,
    employeeId: userId,
    endTime: datetime.timestamp()
  });

  if (ended.error) {
    log.error("Failed to end the timers on end shift", {
      companyId,
      error: ended.error
    });
    return data(
      { success: false, message: "Failed to end your timers" },
      { status: 500 }
    );
  }
  // Batch time posts when the batch completes: this skips it.
  await postEndedProductionEvents(client, {
    companyId,
    userId,
    ids: ended.data.map((event) => event.id)
  });

  const settings = await client
    .from("companySettings")
    .select("timeCardEnabled")
    .eq("id", companyId)
    .single();
  if (settings.error) {
    log.error("Failed to read the time card setting on end shift", {
      companyId,
      error: settings.error
    });
  }

  if (settings.data?.timeCardEnabled) {
    const clockOutResult = await client
      .from("timeCardEntry")
      .update({
        clockOut: datetime.timestamp(),
        updatedBy: userId
      })
      .eq("employeeId", userId)
      .eq("companyId", companyId)
      .is("clockOut", null);

    if (clockOutResult.error) {
      log.error("Failed to clock out on end shift", {
        error: clockOutResult.error
      });
    }
  }

  // In console mode, pin out the operator after ending their shift
  const headers = new Headers();
  if (consoleMode) {
    headers.append("Set-Cookie", await clearConsolePinIn(companyId));
  }

  return data(
    { success: true, message: "Successfully ended shift" },
    headers.has("Set-Cookie") ? { headers } : undefined
  );
}
