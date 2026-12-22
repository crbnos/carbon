// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { isRead } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { resolveConsolePinIn } from "@carbon/auth/console-pin.server";
import { mustConfirmScan } from "@carbon/auth/middleware/security.server";
import {
  consoleDeviceNeedsRenewal,
  setConsoleDevice
} from "@carbon/auth/session.server";
import { isConsoleModeEnabledForCompany } from "@carbon/ee/console.server";
import { getLogger } from "@carbon/logger";
import { redirect } from "@carbon/utils/redirect";
import type { MiddlewareFunction } from "react-router";
import { userContext } from "#/context";
import { forgetTerminalResponse } from "#/services/console-mode.server";
import { getLocation, setLocation } from "#/services/location.server";
import { isScanWriterPath } from "#/utils/kanban";

const log = getLogger("mes", "user-middleware");

export const userMiddleware: MiddlewareFunction = async (
  { context, request },
  next
) => {
  // A scanned start or end link is marked to confirm before `authorize` can
  // send it to sign-in, MFA or unlock: the return from each arrives from this
  // site, and an unmarked link would then write at once.
  if (isRead(request) && isScanWriterPath(new URL(request.url).pathname)) {
    mustConfirmScan(request);
  }

  const {
    caller,
    client,
    companyId,
    userId,
    sessionUserId,
    consoleMode,
    permissions
  } = await authorize(request, {}, { allowUnpinnedConsole: true });

  // The MES is the shop floor's screen, not an API: an API key's writes here
  // would post as the system (its key cannot ride the signed ERP call).
  if (caller === "apiKey") {
    throw new Response("An API key cannot use the MES", { status: 403 });
  }

  // The session flag alone is not trusted: console mode is a commercial
  // feature, and the company flag outlives a lapsed entitlement. When the
  // company has DEFINITELY switched console mode off or is not entitled to it,
  // sign the terminal out, or it keeps the station account with no PIN. A
  // settings read error (`null`) keeps the session and logs: a blip must not strand the kiosk.
  const consoleEnabled = consoleMode
    ? await isConsoleModeEnabledForCompany(client, companyId)
    : false;

  if (consoleMode && consoleEnabled === null) {
    log.warning("Console mode state unknown; keeping the console session", {
      companyId
    });
  }

  if (consoleMode && consoleEnabled === false) {
    // A write never runs: it was authenticated as the pinned operator.
    return forgetTerminalResponse(request);
  }

  const { location, updated } = await getLocation(request, client, {
    companyId,
    userId
  });

  // Pin-in state from the signed cookie, re-validated against the database
  // (console mode comes from the auth session). `authorize` resolved
  // the same value into `userId`, memoized for this request.
  const pinIn = consoleMode
    ? await resolveConsolePinIn(request, companyId, sessionUserId)
    : null;

  context.set(userContext, {
    locationId: location,
    companyId,
    sessionUserId,
    consoleMode,
    consoleEnabled: consoleMode ? consoleEnabled : null,
    effectiveUserId: pinIn?.userId ?? sessionUserId,
    permissions,
    pinnedInUser: pinIn
      ? {
          userId: pinIn.userId,
          name: pinIn.name,
          avatarUrl: pinIn.avatarUrl,
          pinnedAt: pinIn.pinnedAt
        }
      : null
  });

  const cookies: string[] = [];
  if (updated) cookies.push(setLocation(companyId, location));
  // Never on a write, and only when missing or due: leaving console mode clears
  // it, and a request in flight during the leave would write it back.
  if (
    consoleMode &&
    consoleEnabled === true &&
    isRead(request) &&
    (await consoleDeviceNeedsRenewal(request, companyId))
  ) {
    cookies.push(await setConsoleDevice(companyId));
  }

  // Relative, never `request.url`: behind a reverse proxy that is the internal
  // origin, off the domain the session cookie is scoped to. Only a read: a
  // write's URL is usually an action-only route, with no loader for the GET.
  if (updated && isRead(request)) {
    const { pathname, search } = new URL(request.url);
    const headers = new Headers();
    for (const cookie of cookies) headers.append("Set-Cookie", cookie);
    return redirect(`${pathname}${search}`, { headers });
  }

  // A write keeps going with the new cookies on its response — the request
  // already has `location` in context. Redirecting it would drop the write.
  if (cookies.length === 0) return;
  const response = (await next()) as Response;
  for (const cookie of cookies) response.headers.append("Set-Cookie", cookie);
  return response;
};
