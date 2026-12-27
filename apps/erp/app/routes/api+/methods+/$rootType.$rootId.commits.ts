// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { z } from "zod";
import { methodCommitFieldsValidator } from "~/modules/items/items.models";
import {
  methodApiInvalid,
  methodApiResponse,
  methodRootOperations,
  methodRootTypeValidator
} from "~/utils/method-api.server";

const pageValidator = z.object({
  before: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional()
});

/** GET ?before=&limit= — the method's commits, newest first. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const type = methodRootTypeValidator.safeParse(params.rootType);
  if (!type.success) return methodApiInvalid("Unknown method type");
  const search = new URL(request.url).searchParams;
  const page = pageValidator.safeParse({
    before: search.get("before") ?? undefined,
    limit: search.get("limit") ?? undefined
  });
  if (!page.success) return methodApiInvalid("Invalid page", page.error.issues);
  const { api } = await authorize(request);
  return methodApiResponse(
    await methodRootOperations(api, type.data).commits(
      params.rootId ?? "",
      page.data
    )
  );
}

/**
 * POST `{ baseRevision, message, changes }` with an `Idempotency-Key` header —
 * commit the changes as one revision. A retry with the same key returns the
 * first revision. 409 names the later commits and the conflicting fields;
 * 422 names the refused changes.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  const type = methodRootTypeValidator.safeParse(params.rootType);
  if (!type.success) return methodApiInvalid("Unknown method type");
  const idempotencyKey = request.headers.get("Idempotency-Key");
  if (!idempotencyKey) {
    return methodApiInvalid("An Idempotency-Key header is required");
  }
  const body = methodCommitFieldsValidator.safeParse({
    ...(await request.json().catch(() => ({}))),
    source: "Editor",
    idempotencyKey
  });
  if (!body.success) {
    return methodApiInvalid("Invalid commit", body.error.issues);
  }
  const { api } = await authorize(request);
  return methodApiResponse(
    await methodRootOperations(api, type.data).create(
      params.rootId ?? "",
      body.data
    ),
    201
  );
}
