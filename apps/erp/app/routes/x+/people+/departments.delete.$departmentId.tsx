// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import { deleteDepartment } from "~/modules/people/people.service";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.People.Departments.View);

  const { departmentId } = params;
  if (!departmentId) throw notFound("departmentId not found");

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

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(
    request,
    Permissions.People.Departments.Full
  );

  const { departmentId } = params;
  if (!departmentId) {
    throw redirect(
      path.to.departments,
      await flash(request, error(null, "Failed to get department id"))
    );
  }

  const { error: deleteDepartmentError } = await deleteDepartment(
    client,
    departmentId
  );
  if (deleteDepartmentError) {
    throw redirect(
      path.to.departments,
      await flash(
        request,
        error(deleteDepartmentError, "Failed to delete department")
      )
    );
  }

  throw redirect(
    path.to.departments,
    await flash(request, success("Successfully deleted department"))
  );
}

export default function DeleteDepartmentRoute() {
  const { departmentId } = useParams();
  const { department } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.departments);
  const { t } = useLingui();

  if (!department) return null;
  if (!departmentId) throw new Error("departmentId is not found");

  const name = department.name;
  return (
    <ConfirmDelete
      action={path.to.deleteDepartment(departmentId)}
      name={name}
      text={t`Are you sure you want to delete the department: ${name}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
