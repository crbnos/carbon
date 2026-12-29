// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { classify } from "@carbon/database/database-error";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, useLoaderData } from "react-router";
import { issueTypeValidator } from "~/modules/quality/quality.models";
import {
  getIssueTypeByName,
  upsertIssueType
} from "~/modules/quality/quality.service";
import IssueTypeForm from "~/modules/quality/ui/IssueTypes/IssueTypeForm";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Quality.IssueTypes.View);

  const { id } = params;
  if (!id) throw notFound("id not found");

  const nonConformanceType = await api.quality.getIssueType({
    nonConformanceTypeId: id
  });

  if (nonConformanceType.error) {
    throw redirect(
      path.to.issueTypes,
      await flash(
        request,
        error(nonConformanceType.error, "Failed to get issue type")
      )
    );
  }

  return {
    nonConformanceType: nonConformanceType.data
  };
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Quality.IssueTypes.Edit
  );

  const formData = await request.formData();
  const validation = await validator(issueTypeValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;
  if (!id) throw new Error("id not found");

  const duplicateIssueType = await getIssueTypeByName(
    client,
    companyId,
    d.name,
    id
  );
  if (duplicateIssueType.data) {
    return validationError({
      fieldErrors: { name: "An issue type with this name already exists" }
    });
  }

  const updateIssueType = await upsertIssueType(client, {
    id,
    ...d,
    customFields: setCustomFields(formData),
    updatedBy: userId
  });

  if (classify(updateIssueType.error)?.kind === "duplicate") {
    return validationError({
      fieldErrors: { name: "An issue type with this name already exists" }
    });
  }
  if (updateIssueType.error) {
    return data(
      {},
      await flash(
        request,
        error(updateIssueType.error, "Failed to update issue type")
      )
    );
  }

  throw redirect(
    path.to.issueTypes,
    await flash(request, success("Updated issue type"))
  );
}

export default function EditIssueTypeRoute() {
  const { nonConformanceType } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();

  const initialValues = {
    id: nonConformanceType.id ?? undefined,
    name: nonConformanceType.name ?? "",
    ...getCustomFields(nonConformanceType.customFields)
  };

  return (
    <IssueTypeForm
      key={initialValues.id}
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
