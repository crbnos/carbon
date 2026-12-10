// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { methodChangeRequestStatus } from "@carbon/database/lifecycle";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { z } from "zod";
import {
  methodChangeRequestRootValidator,
  methodChangeRequestSubmitValidator
} from "~/modules/items/items.models";
import { methodApiInvalid, methodApiResponse } from "~/utils/method-api.server";

const rootTypeValidator = methodChangeRequestRootValidator.shape.type;

const pageValidator = z.object({
  statuses: z.array(z.enum(methodChangeRequestStatus.states)).min(1).optional(),
  after: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional()
});

/** GET ?status=&after=&limit= — the method's change requests, oldest first. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const type = rootTypeValidator.safeParse(params.rootType);
  if (!type.success) return methodApiInvalid("Unknown method type");
  const search = new URL(request.url).searchParams;
  const statuses = search.getAll("status");
  const page = pageValidator.safeParse({
    statuses: statuses.length > 0 ? statuses : undefined,
    after: search.get("after") ?? undefined,
    limit: search.get("limit") ?? undefined
  });
  if (!page.success) return methodApiInvalid("Invalid page", page.error.issues);
  const { api } = await authorize(request);
  return methodApiResponse(
    await api.items.getMethodChangeRequests({
      root: { type: type.data, id: params.rootId ?? "" },
      ...page.data
    })
  );
}

/**
 * POST `{ baseRevision, changes, baseValues, message, approve? }` — submit
 * the changes for approval. With `approve`, an approver's change merges at
 * once.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  const type = rootTypeValidator.safeParse(params.rootType);
  if (!type.success) return methodApiInvalid("Unknown method type");
  const body = methodChangeRequestSubmitValidator.safeParse({
    ...(await request.json().catch(() => ({}))),
    root: { type: type.data, id: params.rootId ?? "" }
  });
  if (!body.success) {
    return methodApiInvalid("Invalid change request", body.error.issues);
  }
  const { api } = await authorize(request);
  return methodApiResponse(await api.items.submitMethodChange(body.data), 201);
}
