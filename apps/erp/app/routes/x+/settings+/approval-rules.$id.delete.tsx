// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { deleteApprovalRule } from "@carbon/ee/approvals.server";
import { requireFeature } from "@carbon/ee/plan.server";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { getParams, path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Settings.ApprovalRules.Full
  );

  await requireFeature({
    request,
    companyId,
    redirectTo: path.to.settings,
    feature: "APPROVAL_RULES"
  });

  const { id } = params;
  if (!id) throw new Error("Rule ID is required");

  const result = await deleteApprovalRule(client, id, companyId);

  if (result.error) {
    throw redirect(
      path.to.approvalRules,
      await flash(
        request,
        error(result.error, "Failed to delete approval rule")
      )
    );
  }

  throw redirect(
    `${path.to.approvalRules}?${getParams(request)}`,
    await flash(request, success("Approval rule deleted successfully"))
  );
}
