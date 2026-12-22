// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import type { StoredGrant } from "@carbon/database/access-write";
import { requireFeature } from "@carbon/ee/plan.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { EmployeeTypeForm } from "~/modules/users/ui";
import { employeeTypeValidator } from "~/modules/users/users.models";
import { path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  // Edit, as `createEmployeeType` asks: the grants are written without RLS.
  const { companyId } = await authorize(
    request,
    Permissions.Users.EmployeeTypes.Edit
  );
  await requireFeature({
    request,
    companyId,
    redirectTo: path.to.employeeAccounts,
    feature: "PERMISSIONS"
  });
  return null;
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(employeeTypeValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { name, grants } = input.data;
  const { api } = await authorize(args.request);
  const result = await api.users.createEmployeeType({ name, grants });
  return respond(args.request, result).redirect(path.to.employeeTypes, {
    message: "Employee type created",
    onError: path.to.newEmployeeType
  });
}

// Every MES screen, as every role had before MES screens could be hidden.
const NEW_ROLE_GRANTS: StoredGrant[] = [
  { module: "Mes", page: null, level: "View" }
];

export default function NewEmployeeTypesRoute() {
  return (
    <EmployeeTypeForm initialValues={{ name: "", grants: NEW_ROLE_GRANTS }} />
  );
}
