// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import type { Json } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { requireFeature } from "@carbon/ee/plan.server";
import { CURRENT_DEFINITION_FORMAT_VERSION } from "@carbon/ee/workflows";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { workflowVersionValidator } from "~/modules/workflows/workflows.models";
import {
  getWorkflowVersion,
  getWorkflowVersions,
  insertWorkflowVersion
} from "~/modules/workflows/workflows.service";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Workflows.Workflows.Create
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
  const validation = await validator(workflowVersionValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const source = await getWorkflowVersion(
    client,
    validation.data.copyFromVersionId,
    companyId
  );

  if (source.error || !source.data) {
    return data(
      { success: false },
      await flash(request, error(source.error, "Could not read that version"))
    );
  }

  const existing = await getWorkflowVersions(client, id, companyId);
  const highest = existing.data?.[0]?.versionNumber ?? 0;

  const created = await insertWorkflowVersion(client, {
    workflowId: id,
    companyId,
    versionNumber: highest + 1,
    nodes: source.data.nodes as NonNullable<Json>,
    edges: source.data.edges as NonNullable<Json>,
    formatVersion: CURRENT_DEFINITION_FORMAT_VERSION,
    createdBy: userId
  });

  if (created.error || !created.data) {
    return data(
      { success: false },
      await flash(request, error(created.error, "Failed to create a version"))
    );
  }

  throw redirect(
    `${path.to.workflow(id)}?version=${created.data.id}`,
    await flash(
      request,
      success(`Created version ${created.data.versionNumber}`)
    )
  );
}
