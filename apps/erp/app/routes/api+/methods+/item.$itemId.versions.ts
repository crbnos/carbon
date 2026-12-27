// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { anyOf, ITEM_PAGES } from "@carbon/database/access";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";

/** GET — an item's method versions, newest first, each a Draft with the label it would take. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, anyOf(ITEM_PAGES, "View"));
  const result = await api.items.getMakeMethods({
    itemId: params.itemId ?? ""
  });
  if (result.error)
    throw data(
      { error: result.error.message },
      { status: result.error.status }
    );
  return result.data
    .map(({ id, version, status, versionLabel, nextRelease }) => ({
      id,
      version,
      status,
      versionLabel,
      nextRelease
    }))
    .toSorted((a, b) => b.version - a.version);
}
