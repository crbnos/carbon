// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { getPathToMakeMethod } from "~/modules/items/ui/Methods/utils";

/** POST: the Draft or trial is deleted; the editor opens the version that stands in its place. */
export async function action({ request, params }: ActionFunctionArgs) {
  const { api } = await authorize(request);
  const result = await api.items.discardMethodVersion({ id: params.id ?? "" });
  if (result.error) return result;
  throw redirect(getPathToMakeMethod(result.data.fallbackId));
}
