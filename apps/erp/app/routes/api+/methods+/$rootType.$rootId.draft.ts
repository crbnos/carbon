// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { methodDraftValidator } from "~/modules/items/items.models";
import {
  methodApiInvalid,
  methodApiResponse,
  methodRootTypeValidator
} from "~/utils/method-api.server";

/** GET — your draft of the method, and who else is editing it. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const type = methodRootTypeValidator.safeParse(params.rootType);
  if (!type.success) return methodApiInvalid("Unknown method type");
  const { api } = await authorize(request);
  return methodApiResponse(
    await api.items.getMethodDraft({
      root: { type: type.data, id: params.rootId ?? "" }
    })
  );
}

/**
 * PUT `{ baseRevision, changes, baseValues }` — save your draft, replacing the
 * one before. DELETE — discard it.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  const type = methodRootTypeValidator.safeParse(params.rootType);
  if (!type.success) return methodApiInvalid("Unknown method type");
  const root = { type: type.data, id: params.rootId ?? "" };

  if (request.method === "DELETE") {
    const { api } = await authorize(request);
    return methodApiResponse(await api.items.discardMethodDraft({ root }));
  }
  if (request.method !== "PUT") {
    return Response.json(
      {
        error: {
          type: "validation",
          message: "Use PUT or DELETE",
          details: null
        }
      },
      { status: 405, headers: { Allow: "GET, PUT, DELETE" } }
    );
  }
  const body = methodDraftValidator.safeParse({
    ...(await request.json().catch(() => ({}))),
    root
  });
  if (!body.success) {
    return methodApiInvalid("Invalid draft", body.error.issues);
  }
  const { api } = await authorize(request);
  return methodApiResponse(await api.items.saveMethodDraft(body.data));
}
