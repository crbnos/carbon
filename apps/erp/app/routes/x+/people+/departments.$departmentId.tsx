// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { departmentValidator } from "~/modules/people/people.models";
import { upsertDepartment } from "~/modules/people/people.service";
import { DepartmentForm } from "~/modules/people/ui/Departments";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.People.Departments.View);

  const { departmentId } = params;
  if (!departmentId) throw notFound("Department ID was not found");

  const department = await api.people.getDepartment({ departmentId });

  if (department.error) {
    throw redirect(
      path.to.departments,
      await flash(request, error(department.error, "Failed to get department"))
    );
  }

  return {
    department: department.data
  };
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, userId } = await authorize(
    request,
    Permissions.People.Departments.Create
  );

  const formData = await request.formData();
  const validation = await validator(departmentValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;
  if (!id) throw notFound("Department ID was not found");

  const updateDepartment = await upsertDepartment(client, {
    id,
    ...d,
    updatedBy: userId,
    customFields: setCustomFields(formData)
  });

  if (updateDepartment.error) {
    throw redirect(
      path.to.departments,
      await flash(
        request,
        error(updateDepartment.error, "Failed to update department")
      )
    );
  }

  throw redirect(
    path.to.departments,
    await flash(request, success("Department updated"))
  );
}

export default function DepartmentRoute() {
  const { department } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();

  const initialValues = {
    id: department.id,
    name: department.name,
    parentDepartmentId: department.parentDepartmentId ?? undefined,
    ...getCustomFields(department.customFields)
  };

  return (
    <DepartmentForm
      open={dialog.open}
      onClose={dialog.close}
      key={initialValues.id}
      initialValues={initialValues}
    />
  );
}
