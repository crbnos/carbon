// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { LoaderFunctionArgs } from "react-router";
import {
  methodApiInvalid,
  methodApiResponse,
  methodRootTypeValidator
} from "~/utils/method-api.server";

/** GET — one level of a method: its rows, links and head revision. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const type = methodRootTypeValidator.safeParse(params.rootType);
  if (!type.success) return methodApiInvalid("Unknown method type");
  const { api } = await authorize(request);
  return methodApiResponse(
    await api.items.getMethodDocument({
      root: { type: type.data, id: params.rootId ?? "" }
    })
  );
}
