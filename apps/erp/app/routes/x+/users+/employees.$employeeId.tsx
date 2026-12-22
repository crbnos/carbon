// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { isAdminType, Permissions } from "@carbon/database/access";
import {
  getScimManagedUserIds,
  getScimOwnedFields
} from "@carbon/ee/scim.server";
import { validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { usePlanGate } from "~/hooks/usePlanGate";
import { EmployeePermissionsForm } from "~/modules/users/ui";
import { employeeValidator } from "~/modules/users/users.models";
import { getEmployee, getEmployeeTypes } from "~/modules/users/users.service";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { companyId, api } = await authorize(
    request,
    Permissions.Users.Accounts.View
  );

  const { employeeId } = params;
  if (!employeeId) throw notFound("employeeId not found");

  const client = getCarbonServiceRole();

  const [
    employee,
    employeeTypes,
    grants,
    roleGrants,
    effectiveAccess,
    scimManaged,
    scimOwned
  ] = await Promise.all([
    getEmployee(client, employeeId, companyId),
    getEmployeeTypes(client, companyId),
    api.users.getAccessGrants({
      subjectType: "person",
      subjectId: employeeId
    }),
    api.users.getRoleGrants({}),
    api.users.getEffectiveAccess({ userId: employeeId }),
    getScimManagedUserIds(client, companyId, [employeeId]),
    getScimOwnedFields(client, companyId, employeeId)
  ]);

  // An invited person is not a member yet, so they hold no access: that
  // notFound is an answer, every other error is a failed read.
  const accessError =
    effectiveAccess.error?.category === "notFound"
      ? null
      : effectiveAccess.error;
  if (
    employee.error ||
    employeeTypes.error ||
    grants.error ||
    roleGrants.error ||
    accessError
  ) {
    throw redirect(
      path.to.employeeAccounts,
      await flash(
        request,
        error(
          employee.error ??
            employeeTypes.error ??
            grants.error ??
            roleGrants.error ??
            accessError,
          "Failed to load employee"
        )
      )
    );
  }

  return {
    employee: employee.data,
    employeeTypes: employeeTypes.data.map((type) => ({
      id: type.id,
      name: type.name,
      admin: isAdminType(type, companyId)
    })),
    access: grants.data,
    roleGrants: roleGrants.data,
    effectiveAccess: effectiveAccess.data ?? [],
    // A failed read only hides the note; the drawer still works.
    isScimManaged: scimManaged.data.includes(employeeId),
    // The save refuses a type change too; this only shows it.
    isTypeSetByScim: scimOwned.data.employeeType
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(employeeValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.users.updateEmployeePermissions(input.data);
  return respond(args.request, result).redirect(path.to.employeeAccounts, {
    message: "Permissions updated"
  });
}

export default function UsersEmployeeRoute() {
  const {
    employee,
    employeeTypes,
    access,
    roleGrants,
    effectiveAccess,
    isScimManaged,
    isTypeSetByScim
  } = useLoaderData<typeof loader>();
  const { isGated } = usePlanGate({ feature: "PERMISSIONS" });

  const initialValues = {
    id: employee?.id || "",
    employeeType: employee?.employeeTypeId ?? "",
    expectedVersion: access.accessVersion,
    grants: access.grants
  };

  return (
    <EmployeePermissionsForm
      key={initialValues.id}
      employee={{
        name: employee?.name || "",
        email: employee?.email ?? null,
        avatarUrl: employee?.avatarUrl ?? null
      }}
      employeeTypes={employeeTypes}
      roleGrants={roleGrants}
      effectiveAccess={effectiveAccess}
      isScimManaged={isScimManaged}
      isTypeSetByScim={isTypeSetByScim}
      initialValues={initialValues}
      // Without the plan, own settings can still be removed; the server allows only that.
      removeOnly={isGated}
    />
  );
}
