// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";

/**
 * Toggle a tool↔step link from the step editor's "Tools" picker (method/item tier).
 * `toolId` is the tool ITEM id — the picker offers the whole tool library, and the
 * operation ensures the operation-level tool row exists before linking.
 */
export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const formData = await request.formData();
  const toolId = String(formData.get("toolId") ?? "");
  const methodOperationStepId = String(formData.get("stepId") ?? "");
  const linked = formData.get("linked") === "true";

  if (!toolId || !methodOperationStepId) {
    return data({ success: false }, { status: 400 });
  }

  const { api, client, companyId } = await authorize(request);
  const step = await client
    .from("methodOperationStep")
    .select("operationId")
    .eq("id", methodOperationStepId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (step.error || !step.data) {
    return data({ success: false }, { status: 404 });
  }

  const result = await api.items.setMethodOperationToolStepLink({
    operationId: step.data.operationId,
    toolId,
    methodOperationStepId,
    linked
  });
  if (result.error) {
    return data(
      { success: false },
      await flash(request, error(null, result.error.message))
    );
  }

  return { success: true };
}
