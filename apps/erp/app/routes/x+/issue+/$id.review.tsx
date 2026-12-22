// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import {
  isIssueLocked,
  nonConformanceReviewerValidator
} from "~/modules/quality/quality.models";
import {
  getIssue,
  insertIssueReviewer
} from "~/modules/quality/quality.service";
import { requireUnlocked } from "~/utils/lockedGuard.server";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Quality.Issues.Edit
  );

  const { id } = params;
  if (!id) throw new Error("Non-conformance ID is required");

  const { client: viewClient } = await authorize(
    request,
    Permissions.Quality.Issues.View
  );
  const issue = await getIssue(viewClient, id);
  await requireUnlocked({
    request,
    isLocked: isIssueLocked(issue.data?.status),
    redirectTo: path.to.issue(id),
    message: "Cannot modify a closed issue. Reopen it first."
  });

  const formData = await request.formData();
  const validation = await validator(nonConformanceReviewerValidator).validate(
    formData
  );

  if (validation.error) {
    return data(
      {
        success: false
      },
      await flash(request, error(validation.error, "Invalid reviewer"))
    );
  }

  const updateCurrency = await insertIssueReviewer(client, {
    ...validation.data,
    nonConformanceId: id,
    companyId,
    createdBy: userId
  });

  if (updateCurrency.error) {
    return data(
      {
        success: false
      },
      await flash(
        request,
        error(updateCurrency.error, "Failed to insert reviewer")
      )
    );
  }

  return {
    success: true
  };
}
