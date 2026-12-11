// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import {
  methodChangeDecisionValidator,
  methodChangeResubmitValidator
} from "~/modules/items/items.models";
import { methodApiInvalid, methodApiResponse } from "~/utils/method-api.server";

const previewValidator = z.object({
  requestId: z.string().min(1),
  targetMakeMethodId: z.string().min(1).optional(),
  rows: z.array(z.string().min(1)).min(1).max(2000).optional()
});

const actionValidator = z.enum(["reject", "withdraw", "resubmit", "preview"]);

/**
 * POST — decide or take back a change request. `reject` takes `{ notes? }`;
 * `resubmit` takes `{ baseRevision, changes, baseValues, message }`;
 * `withdraw` takes nothing. `preview` (read only) takes
 * `{ targetMakeMethodId?, rows? }`.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  const intent = actionValidator.safeParse(params.action);
  if (!intent.success) return methodApiInvalid("Unknown request action");
  const json = {
    ...(await request.json().catch(() => ({}))),
    requestId: params.requestId ?? ""
  };
  const { api } = await authorize(request);
  switch (intent.data) {
    case "reject": {
      const body = methodChangeDecisionValidator.safeParse(json);
      if (!body.success) {
        return methodApiInvalid("Invalid rejection", body.error.issues);
      }
      return methodApiResponse(await api.items.rejectMethodChange(body.data));
    }
    case "withdraw":
      return methodApiResponse(
        await api.items.withdrawMethodChange({ requestId: json.requestId })
      );
    case "resubmit": {
      const body = methodChangeResubmitValidator.safeParse(json);
      if (!body.success) {
        return methodApiInvalid("Invalid change request", body.error.issues);
      }
      return methodApiResponse(await api.items.resubmitMethodChange(body.data));
    }
    case "preview": {
      const body = previewValidator.safeParse(json);
      if (!body.success) {
        return methodApiInvalid("Invalid preview", body.error.issues);
      }
      return methodApiResponse(
        await api.items.previewMethodChangeRequest(body.data)
      );
    }
  }
}
