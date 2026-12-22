// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { setConsolePinIn } from "@carbon/auth/console-pin.server";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { userContext } from "#/context";
import { verifyConsolePin } from "#/services/console-pin.server";

export async function action({ request, context }: ActionFunctionArgs) {
  assertIsPost(request);
  const formData = await request.formData();
  const { companyId, sessionUserId, consoleMode } = await authorize(
    request,
    {},
    { allowUnpinnedConsole: true }
  );

  // `userMiddleware` already asked the console gate (flag AND entitlement) for
  // this console session; `null` there means it could not tell, and pinning in
  // on an unknown answer is refused.
  if (!consoleMode || context.get(userContext)?.consoleEnabled !== true) {
    return data({ error: "Console mode is not enabled" }, { status: 403 });
  }

  const userId = formData.get("userId");
  const pin = formData.get("pin");

  if (typeof userId !== "string" || !userId) {
    return data({ error: "userId is required" }, { status: 400 });
  }

  const checked = await verifyConsolePin(request, {
    companyId,
    sessionUserId,
    userId,
    pin: typeof pin === "string" ? pin : ""
  });
  if (!checked.ok) {
    return data({ error: checked.error }, { status: checked.status });
  }

  // Return data (not a redirect) so the caller's fetcher revalidates the shell
  // loader — the `_layout` shouldRevalidate has an explicit case for this
  // action, and a redirect would drop the form context it matches on.
  return data(
    { success: true },
    {
      headers: {
        "Set-Cookie": await setConsolePinIn(companyId, sessionUserId, {
          userId,
          // From the database, never the form: the cookie is signed, so what it
          // says about the operator must be what we looked up.
          name: checked.person.name,
          avatarUrl: checked.person.avatarUrl,
          pinnedAt: Date.now()
        })
      }
    }
  );
}
