// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { z } from "zod";
import { methodApiInvalid, methodApiResponse } from "~/utils/method-api.server";

const pageValidator = z.object({
  after: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional()
});

/** GET ?after=&limit= — the open jobs of the version's item, with where each stands. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const search = new URL(request.url).searchParams;
  const page = pageValidator.safeParse({
    after: search.get("after") ?? undefined,
    limit: search.get("limit") ?? undefined
  });
  if (!page.success) return methodApiInvalid("Invalid page", page.error.issues);
  const { api } = await authorize(request);
  return methodApiResponse(
    await api.production.getMethodRollout({
      makeMethodId: params.id ?? "",
      ...page.data
    })
  );
}

const upgradeValidator = z.object({
  jobs: z.array(
    z.object({ jobId: z.string(), expectedRevision: z.number().int() })
  ),
  keepJobOnConflict: z.boolean().optional()
});

/** POST `{ jobs: [{ jobId, expectedRevision }], keepJobOnConflict }` — queue the jobs' upgrades. */
export async function action({ request, params }: ActionFunctionArgs) {
  const body = upgradeValidator.safeParse(
    await request.json().catch(() => ({}))
  );
  if (!body.success) {
    return methodApiInvalid("Invalid upgrade", body.error.issues);
  }
  const { api } = await authorize(request);
  return methodApiResponse(
    await api.production.upgradeJobMethods({
      makeMethodId: params.id ?? "",
      ...body.data
    }),
    202
  );
}
