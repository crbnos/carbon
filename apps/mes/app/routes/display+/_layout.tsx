// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { CarbonProvider } from "@carbon/auth";
import { requireAuthSession } from "@carbon/auth/session.server";
import type {
  LoaderFunctionArgs,
  MiddlewareFunction,
  ShouldRevalidateFunction
} from "react-router";
import { Outlet, useLoaderData } from "react-router";
import { userMiddleware } from "#/middleware/user";
import { path } from "#/utils/path";

/**
 * Layout for the wall-mounted work center displays.
 *
 * Deliberately a sibling of `x+` rather than a child: the `/x` layout renders
 * the sidebar, pin-in overlay, console pill and time-card warning, none of
 * which belong on a screen nobody touches. Reusing `userMiddleware` keeps the
 * same auth, company and location scoping without inheriting that chrome.
 *
 * `CarbonProvider` is the one piece of `/x` that IS load-bearing here. It is
 * the only thing in the app that renews the auth session — it polls each
 * minute and refreshes ten minutes before the access token expires. Without it
 * a display would authenticate once, run until the token lapsed roughly an
 * hour later, and then redirect to the login page and sit there. These screens
 * are meant to hang on a wall for months, so an hour of uptime is no uptime.
 */
export const middleware: MiddlewareFunction[] = [userMiddleware];

/**
 * The refreshed session reaches the client through this loader, and the
 * refresh asks for no other loader to re-run.
 */
export const shouldRevalidate: ShouldRevalidateFunction = ({
  formAction,
  defaultShouldRevalidate
}) => formAction === path.to.refreshSession || defaultShouldRevalidate;

export async function loader({ request }: LoaderFunctionArgs) {
  // `verify: false` skips the `auth.getUser` round-trip on every load. The
  // display boards revalidate their own data every 30s, which re-runs this
  // loader too, so verifying here would hit the auth server once per screen per
  // tick for a board that hangs on the wall for months. `requireAuthSession`
  // still refreshes the token when it is expiring, and `CarbonProvider` (below)
  // renews it client-side — so the cheap revalidation keeps `expiresAt` fresh
  // and the session refreshes silently rather than reloading the page.
  const { expiresAt, expiresIn } = await requireAuthSession(request, {
    verify: false
  });

  // The boards read through their loaders, never the browser's client, and a
  // refresh goes by `expiresAt` alone: the browser gets no token. A wall
  // display is often a console terminal, whose token is the station
  // account's, and nobody watches a screen nobody touches.
  return { session: { accessToken: "", expiresAt, expiresIn } };
}

export default function DisplayLayout() {
  const { session } = useLoaderData<typeof loader>();

  return (
    <CarbonProvider session={session}>
      <Outlet />
    </CarbonProvider>
  );
}
