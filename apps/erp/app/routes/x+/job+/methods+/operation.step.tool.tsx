// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { setJobOperationToolStepLink } from "~/modules/production/production.service";

/**
 * Toggle a tool↔step link from the step editor's "Tools" picker (job tier).
 * `toolId` is the tool ITEM id — the picker offers the whole tool library, and the
 * service ensures the operation-level tool row exists before linking.
 */
export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Production.Jobs.Edit
  );

  const formData = await request.formData();
  const toolId = String(formData.get("toolId") ?? "");
  const jobOperationStepId = String(formData.get("stepId") ?? "");
  const linked = formData.get("linked") === "true";

  if (!toolId || !jobOperationStepId) {
    return data({ success: false }, { status: 400 });
  }

  // Verify the step belongs to the caller's company before linking. The
  // join-table RLS only checks the tool's company, not the step side
  // (jobOperationToolStep has no companyId), so an unscoped stepId could
  // otherwise link across tenants. The RLS-scoped read returns nothing for a
  // foreign step.
  const step = await client
    .from("jobOperationStep")
    .select("id, operationId")
    .eq("id", jobOperationStepId)
    .single();
  if (step.error || !step.data?.operationId) {
    return data({ success: false }, { status: 404 });
  }

  const result = await setJobOperationToolStepLink(client, {
    operationId: step.data.operationId,
    toolId,
    jobOperationStepId,
    linked,
    companyId,
    createdBy: userId
  });
  if (result.error) {
    return data(
      { success: false },
      await flash(request, error(result.error, "Failed to update step tools"))
    );
  }

  return { success: true };
}
