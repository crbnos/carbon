// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { methodApiInvalid, methodApiResponse } from "~/utils/method-api.server";

const bodyValidator = z.object({ version: z.number().int().min(0) });

/** POST `{ version }` — a new Draft version copied from this one; answers its id. */
export async function action({ request, params }: ActionFunctionArgs) {
  const body = bodyValidator.safeParse(await request.json().catch(() => ({})));
  if (!body.success)
    return methodApiInvalid("Invalid version", body.error.issues);
  const { api } = await authorize(request);
  const result = await api.items.createMethodVersion({
    copyFromId: params.id ?? "",
    version: body.data.version
  });
  return methodApiResponse(
    result.error ? result : { data: { id: result.data.id }, error: null },
    201
  );
}
