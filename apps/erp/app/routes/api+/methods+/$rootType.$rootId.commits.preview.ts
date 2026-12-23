// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { ActionFunctionArgs } from "react-router";
import { methodCommitPreviewValidator } from "~/modules/items/items.models";
import {
  methodApiInvalid,
  methodApiResponse,
  methodRootTypeValidator
} from "~/utils/method-api.server";

/**
 * POST `{ baseRevision, changes, proposal?, onWaiting? }` — what committing the changes would write,
 * refuse and conflict with, planned against the head revision. Writes
 * nothing, so it needs no `Idempotency-Key`.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  const type = methodRootTypeValidator.safeParse(params.rootType);
  if (!type.success) return methodApiInvalid("Unknown method type");
  const body = methodCommitPreviewValidator.safeParse(
    await request.json().catch(() => ({}))
  );
  if (!body.success) {
    return methodApiInvalid("Invalid changes", body.error.issues);
  }
  const { api } = await authorize(request);
  return methodApiResponse(
    await api.items.previewMethodCommit({
      root: { type: type.data, id: params.rootId ?? "" },
      ...body.data
    })
  );
}
