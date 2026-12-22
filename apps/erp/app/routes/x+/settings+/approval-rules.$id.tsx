// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { approvalRuleValidator } from "@carbon/ee/approvals";
import {
  getApprovalRuleById,
  getApprovalRules,
  upsertApprovalRule
} from "@carbon/ee/approvals.server";
import { requireFeature } from "@carbon/ee/plan.server";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { useUrlParams } from "~/hooks";
import { ApprovalRuleForm } from "~/modules/settings/ui";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Settings.ApprovalRules.View
  );

  await requireFeature({
    request,
    companyId,
    redirectTo: path.to.settings,
    feature: "APPROVAL_RULES"
  });

  const { id } = params;
  if (!id) throw new Error("Rule ID is required");

  const rule = await getApprovalRuleById(client, id, companyId);

  if (rule.error) {
    throw redirect(
      path.to.approvalRules,
      await flash(request, error(rule.error, "Failed to load approval rule"))
    );
  }

  if (!rule.data) {
    throw redirect(
      path.to.approvalRules,
      await flash(request, error(null, "Approval rule not found"))
    );
  }

  return {
    rule: rule.data
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);

  const { companyId, userId } = await authorize(
    request,
    Permissions.Settings.ApprovalRules.Edit
  );

  await requireFeature({
    request,
    companyId,
    redirectTo: path.to.settings,
    feature: "APPROVAL_RULES"
  });

  const serviceRole = getCarbonServiceRole();
  const { id } = params;
  if (!id) throw new Error("Rule ID is required");

  const formData = await request.formData();
  const validation = await validator(approvalRuleValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  // Get existing rule to check permissions
  const rules = await getApprovalRules(serviceRole, companyId);
  const existingRule = rules.data?.find((r) => r.id === id);

  if (!existingRule) {
    throw redirect(
      path.to.approvalRules,
      await flash(request, error(null, "Approval rule not found"))
    );
  }

  const result = await upsertApprovalRule(serviceRole, {
    id,
    updatedBy: userId,
    documentType: validation.data.documentType,
    enabled: validation.data.enabled,
    approverGroupIds: validation.data.approverGroupIds || [],
    defaultApproverId: validation.data.defaultApproverId,
    lowerBoundAmount: validation.data.lowerBoundAmount ?? 0,
    itemId: validation.data.itemId
  });

  if (
    result.error &&
    "fieldErrors" in result.error &&
    Object.keys(result.error.fieldErrors).length > 0
  ) {
    return validationError(
      { fieldErrors: result.error.fieldErrors },
      validation.submittedData
    );
  }

  if (result.error) {
    throw redirect(
      `${path.to.approvalRule(id)}?${getParams(request)}`,
      await flash(
        request,
        error(result.error, "Failed to update approval rule.")
      )
    );
  }

  throw redirect(
    `${path.to.approvalRules}?${getParams(request)}`,
    await flash(request, success("Approval rule updated"))
  );
}

export default function EditApprovalRuleRoute() {
  const { rule } = useLoaderData<typeof loader>();
  const [params] = useUrlParams();
  const dialog = useRouteDialog(
    `${path.to.approvalRules}?${params.toString()}`
  );

  return (
    <ApprovalRuleForm
      rule={rule}
      documentType={rule.documentType}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
