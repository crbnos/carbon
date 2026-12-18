// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { clearConsolePinIn } from "@carbon/auth/console-pin.server";
import {
  clearConsoleDevice,
  destroyAuthSession,
  getAuthSession
} from "@carbon/auth/session.server";
import { getLogger } from "@carbon/logger";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { forgetTerminal } from "#/services/console-toggle";
import { path } from "#/utils/path";

const log = getLogger("mes", "logout");

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const formData = await request.formData();
  // A plain sign-out keeps the terminal: the next sign-in starts in console mode.
  if (formData.get(forgetTerminal.name) !== forgetTerminal.value) {
    return destroyAuthSession(request);
  }

  // The picker's sign-out forgets the terminal too. Safe for anyone at it to
  // press: nobody holds the station's session after it.
  const session = await getAuthSession(request);
  const response = await destroyAuthSession(request);
  response.headers.append("Set-Cookie", await clearConsoleDevice());
  if (session) {
    response.headers.append(
      "Set-Cookie",
      await clearConsolePinIn(session.companyId)
    );
  }
  log.info("Console terminal signed out and forgotten", {
    companyId: session?.companyId,
    userId: session?.userId
  });
  return response;
}

export async function loader() {
  throw redirect(path.to.root);
}
