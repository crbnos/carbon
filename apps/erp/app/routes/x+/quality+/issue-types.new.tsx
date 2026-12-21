// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { classify } from "@carbon/database/database-error";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { issueTypeValidator } from "~/modules/quality/quality.models";
import {
  getIssueTypeByName,
  upsertIssueType
} from "~/modules/quality/quality.service";
import IssueTypeForm from "~/modules/quality/ui/IssueTypes/IssueTypeForm";
import { setCustomFields } from "~/utils/form";
import { getParams, path, requestReferrer } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Quality.IssueTypes.Create);

  return null;
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Quality.IssueTypes.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const validation = await validator(issueTypeValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;

  const duplicateIssueType = await getIssueTypeByName(
    client,
    companyId,
    d.name
  );
  if (duplicateIssueType.data) {
    return validationError({
      fieldErrors: { name: "An issue type with this name already exists" }
    });
  }

  const insertIssueType = await upsertIssueType(client, {
    ...d,
    companyId,
    createdBy: userId,
    customFields: setCustomFields(formData, { isCreate: true })
  });
  if (classify(insertIssueType.error)?.kind === "duplicate") {
    return validationError({
      fieldErrors: { name: "An issue type with this name already exists" }
    });
  }
  if (insertIssueType.error) {
    return modal
      ? insertIssueType
      : redirect(
          requestReferrer(request) ??
            `${path.to.issueTypes}?${getParams(request)}`,
          await flash(
            request,
            error(insertIssueType.error, "Failed to insert issue type")
          )
        );
  }

  return modal
    ? insertIssueType
    : redirect(
        `${path.to.issueTypes}?${getParams(request)}`,
        await flash(request, success("Non-conformance type created"))
      );
}

export default function NewCustomerStatusesRoute() {
  const dialog = useRouteDialog();
  const initialValues = {
    name: ""
  };

  return (
    <IssueTypeForm
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
