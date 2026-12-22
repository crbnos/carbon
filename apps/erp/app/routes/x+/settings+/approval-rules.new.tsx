// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import {
  type ApprovalDocumentType,
  adminApprovedDocumentTypes,
  approvalDocumentType,
  approvalRuleValidator
} from "@carbon/ee/approvals";
import { upsertApprovalRule } from "@carbon/ee/approvals.server";
import { requireFeature } from "@carbon/ee/plan.server";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { ApprovalRuleForm } from "~/modules/settings/ui";
import { path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  const { companyId } = await authorize(
    request,
    Permissions.Settings.ApprovalRules.View
  );

  await requireFeature({
    request,
    companyId,
    redirectTo: path.to.settings,
    feature: "APPROVAL_RULES"
  });

  const url = new URL(request.url);
  const typeParam = url.searchParams.get("type");
  // Admin-approved types take no rule.
  const documentType: ApprovalDocumentType | null =
    approvalDocumentType.find(
      (type) => type === typeParam && !adminApprovedDocumentTypes.includes(type)
    ) ?? null;

  return {
    rule: null,
    documentType: documentType as ApprovalDocumentType | null
  };
}

export async function action({ request }: ActionFunctionArgs) {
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

  const formData = await request.formData();
  const validation = await validator(approvalRuleValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const result = await upsertApprovalRule(serviceRole, {
    createdBy: userId,
    companyId,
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
      path.to.approvalRules,
      await flash(
        request,
        error(result.error, "Failed to create approval rule.")
      )
    );
  }

  throw redirect(
    path.to.approvalRules,
    await flash(request, success("Approval rule created"))
  );
}

export default function NewApprovalRuleRoute() {
  const { rule, documentType } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.approvalRules);

  return (
    <ApprovalRuleForm
      rule={rule}
      documentType={documentType}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
