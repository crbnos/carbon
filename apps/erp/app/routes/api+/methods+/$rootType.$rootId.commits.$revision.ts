// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { LoaderFunctionArgs } from "react-router";
import {
  methodApiInvalid,
  methodApiResponse,
  methodRootOperations,
  methodRootTypeValidator
} from "~/utils/method-api.server";

/** GET — one commit of the method, with its changes. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const type = methodRootTypeValidator.safeParse(params.rootType);
  if (!type.success) return methodApiInvalid("Unknown method type");
  const revision = Number(params.revision);
  if (!Number.isInteger(revision) || revision < 1) {
    return methodApiInvalid("Invalid revision");
  }
  const { api } = await authorize(request);
  return methodApiResponse(
    await methodRootOperations(api, type.data).commit(
      params.rootId ?? "",
      revision
    )
  );
}
