// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";

/**
 * GET — whether an item method version takes commits now, and why not: the
 * editor's lock (`getMethodEditability`), for a control outside the editor's
 * own lock to show it.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request);
  const result = await api.items.getMethodEditability({
    makeMethodId: params.id ?? ""
  });
  if (result.error)
    throw data(
      { error: result.error.message },
      { status: result.error.status }
    );
  return { editable: result.data.editable, message: result.data.message };
}
