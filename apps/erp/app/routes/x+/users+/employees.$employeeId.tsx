// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { isAdminType } from "@carbon/database/access";
import { accessVersion } from "@carbon/database/access-write";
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
  const { companyId, api } = await authorize(request, {
    "users.accounts": "View"
  });

  const { employeeId } = params;
  if (!employeeId) throw notFound("employeeId not found");

  const client = getCarbonServiceRole();

  const [employee, employeeTypes, grants, roleGrants, effectiveAccess] =
    await Promise.all([
      getEmployee(client, employeeId, companyId),
      getEmployeeTypes(client, companyId),
      api.users.getAccessGrants({
        subjectType: "person",
        subjectId: employeeId
      }),
      api.users.getRoleGrants({}),
      api.users.getEffectiveAccess({ userId: employeeId })
    ]);

  if (employee.error || grants.error || roleGrants.error) {
    throw redirect(
      path.to.employeeAccounts,
      await flash(
        request,
        error(
          {
            employee: employee.error,
            grants: grants.error,
            roleGrants: roleGrants.error
          },
          "Failed to load employee"
        )
      )
    );
  }

  return {
    employee: employee.data,
    // What the editor shows; a save over a newer change is refused.
    version: accessVersion(grants.data, employee.data.employeeTypeId ?? null),
    employeeTypes: (employeeTypes.data ?? []).map((type) => ({
      id: type.id,
      name: type.name,
      admin: isAdminType(type, companyId)
    })),
    grants: grants.data,
    roleGrants: roleGrants.data,
    effectiveAccess: effectiveAccess.data ?? []
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(employeeValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const { id, employeeType, grants, version } = input.data;
  const result = await api.users.updateEmployeePermissions({
    id,
    employeeType,
    grants,
    expectedVersion: version
  });
  return respond(args.request, result).redirect(path.to.employeeAccounts, {
    message: "Permissions updated"
  });
}

export default function UsersEmployeeRoute() {
  const {
    employee,
    employeeTypes,
    grants,
    version,
    roleGrants,
    effectiveAccess
  } = useLoaderData<typeof loader>();
  const { isGated } = usePlanGate({ feature: "PERMISSIONS" });

  const initialValues = {
    id: employee?.id || "",
    employeeType: employee?.employeeTypeId ?? "",
    version,
    grants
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
      initialValues={initialValues}
      // Without the plan, own settings can still be removed; the server allows only that.
      removeOnly={isGated}
    />
  );
}
