// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { requireFeature } from "@carbon/ee/plan.server";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { workflowPublishValidator } from "~/modules/workflows/workflows.models";
import { publishWorkflowVersion } from "~/modules/workflows/workflows.service";
import { getDatabaseClient } from "~/services/database.server";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Workflows.Workflows.Edit
  );
  await requireFeature({
    request,
    companyId,
    feature: "WORKFLOWS",
    redirectTo: path.to.workflows
  });

  const { id } = params;
  if (!id) throw new Error("id is not found");

  const formData = await request.formData();
  const validation = await validator(workflowPublishValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const published = await publishWorkflowVersion(client, getDatabaseClient(), {
    workflowId: id,
    versionId: validation.data.versionId,
    companyId,
    userId
  });

  // A non-empty issue list means nothing was written.
  if (!published.ok) {
    return data(
      { ok: false as const, issues: published.issues },
      published.message
        ? await flash(request, error(null, published.message))
        : undefined
    );
  }

  return data(
    { ok: true as const, issues: [] },
    await flash(request, success("Published"))
  );
}
