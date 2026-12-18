// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { redirect, redirectBeforeLoaders } from "@carbon/utils/redirect";
import type { LoaderFunction } from "react-router";
import { path } from "#/utils/path";

export const loader: LoaderFunction = async ({ request }) => {
  return redirect(path.to.operations);
};

export const middleware = [redirectBeforeLoaders(loader)];

/**
 * Never shown: the loader redirects. Without a component React Router serves
 * `/x` as a resource route, so a shell that fails here (a console operator's
 * session) returns a plain-text 500 with no way out. With one, it renders the
 * root error screen and its "sign out". `/`, the installed app and "return
 * home" all land on `/x`.
 */
export default function XIndexRoute() {
  return null;
}
