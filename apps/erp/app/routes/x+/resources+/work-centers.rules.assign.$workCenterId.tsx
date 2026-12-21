// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { requireFeature } from "@carbon/ee/plan.server";
import { assignStorageRule } from "@carbon/ee/rules.server";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { path, requestReferrer } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    // The work center's page or Storage Rules: both write the assignment.
    Permissions.some(
      Permissions.Resources.WorkCenters.Create,
      Permissions.Inventory.StorageRules.Create
    )
  );

  await requireFeature({
    request,
    companyId,
    feature: "STORAGE_RULES",
    redirectTo: path.to.storageRules
  });

  const { workCenterId } = params;
  if (!workCenterId) throw new Error("workCenterId required");

  const formData = await request.formData();
  const ruleId = String(formData.get("ruleId") ?? "");
  if (!ruleId) {
    throw redirect(
      requestReferrer(request) ?? path.to.storageRules,
      await flash(request, error(null, "Rule id required"))
    );
  }

  const result = await assignStorageRule(client, {
    targetType: "workCenter",
    targetId: workCenterId,
    ruleId,
    companyId,
    userId
  });

  if (result.error) {
    throw redirect(
      requestReferrer(request) ?? path.to.storageRules,
      await flash(request, error(result.error, "Failed to assign rule"))
    );
  }

  throw redirect(
    requestReferrer(request) ?? path.to.storageRules,
    await flash(request, success("Rule assigned"))
  );
}
