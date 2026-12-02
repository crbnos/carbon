// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { actionsGained, isAdminType, moduleId } from "@carbon/database/access";
import { accessVersion } from "@carbon/database/access-write";
import { requireFeature } from "@carbon/ee/plan.server";
import { validator } from "@carbon/form";
import { RecordOutlet } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { EmployeeTypeForm } from "~/modules/users/ui";
import { employeeTypeValidator } from "~/modules/users/users.models";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(request, {
    "users.employeeTypes": "View"
  });

  await requireFeature({
    request,
    client,
    companyId,
    redirectTo: path.to.employeeAccounts,
    feature: "PERMISSIONS"
  });

  const { employeeTypeId } = params;
  if (!employeeTypeId) throw notFound("employeeTypeId not found");

  const [employeeType, grants, overrideCounts] = await Promise.all([
    api.users.getEmployeeType({ employeeTypeId }),
    api.users.getAccessGrants({
      subjectType: "role",
      subjectId: employeeTypeId
    }),
    api.users.getRoleOverrideCounts({ employeeTypeId })
  ]);

  // No form without the role's real grants: an empty grid would save as "no access".
  if (employeeType.error || grants.error || overrideCounts.error) {
    throw redirect(
      path.to.employeeTypes,
      await flash(
        request,
        error(
          {
            employeeType: employeeType.error,
            grants: grants.error,
            overrideCounts: overrideCounts.error
          },
          "Failed to load employee type"
        )
      )
    );
  }

  const type = employeeType.data;
  const rows = grants.data;
  return {
    employeeType: type,
    isAdmin: isAdminType(type, companyId),
    grants: rows,
    // What the editor shows; a save over a newer change is refused.
    version: accessVersion(rows, type.name),
    overrideCount: overrideCounts.data[type.id] ?? 0,
    convertedGrowth: rows.flatMap((row) => {
      const gained = actionsGained(row.level, row.convertedFrom);
      const id = row.page ?? moduleId(row.module);
      return id && gained.length > 0 ? [{ id, gained }] : [];
    })
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(employeeTypeValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { id, name, grants, version } = input.data;
  if (!id) throw notFound("id not found");
  const { api } = await authorize(args.request);
  const result = await api.users.updateEmployeeType({
    id,
    name,
    grants,
    expectedVersion: version
  });
  return respond(args.request, result).redirect(path.to.employeeTypes, {
    message: "Updated employee type",
    onError: path.to.employeeType(id)
  });
}

export default function EditEmployeeTypesRoute() {
  const {
    employeeType,
    isAdmin,
    grants,
    version,
    overrideCount,
    convertedGrowth
  } = useLoaderData<typeof loader>();

  const initialValues = {
    id: employeeType.id,
    name: employeeType.name,
    version,
    grants
  };

  return (
    <>
      <EmployeeTypeForm
        key={initialValues.id}
        initialValues={initialValues}
        isAdmin={isAdmin}
        overrideCount={overrideCount}
        convertedGrowth={convertedGrowth}
      />
      <RecordOutlet />
    </>
  );
}
