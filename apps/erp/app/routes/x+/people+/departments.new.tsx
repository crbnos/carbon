// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { data, useSearchParams } from "react-router";
import { departmentValidator } from "~/modules/people/people.models";
import { upsertDepartment } from "~/modules/people/people.service";
import { DepartmentForm } from "~/modules/people/ui/Departments";
import { setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.People.Departments.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const validation = await validator(departmentValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;

  const createDepartment = await upsertDepartment(client, {
    ...d,
    companyId,
    createdBy: userId,
    customFields: setCustomFields(formData, { isCreate: true })
  });

  if (createDepartment.error) {
    return modal
      ? data(
          createDepartment,
          await flash(
            request,
            error(createDepartment.error, "Failed to insert department")
          )
        )
      : redirect(
          path.to.departments,
          await flash(
            request,
            error(createDepartment.error, "Failed to create department.")
          )
        );
  }

  return modal
    ? data(createDepartment, { status: 201 })
    : redirect(
        path.to.departments,
        await flash(request, success("Department created"))
      );
}

export default function NewDepartmentRoute() {
  const dialog = useRouteDialog();
  const [searchParams] = useSearchParams();
  const parentDepartmentId =
    searchParams.get("parentDepartmentId") ?? undefined;

  const initialValues = {
    name: "",
    parentDepartmentId
  };

  return (
    <DepartmentForm
      open={dialog.open}
      onClose={dialog.close}
      initialValues={initialValues}
    />
  );
}
