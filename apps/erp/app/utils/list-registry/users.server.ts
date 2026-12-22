// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";
import {
  CONSOLE_OPERATORS_PAGING,
  EMPLOYEE_TYPES_PAGING,
  EMPLOYEES_PAGING,
  getConsoleOperators,
  getEmployees,
  getEmployeeTypes,
  getUsersWithVerifiedMfa
} from "~/modules/users/users.service";
import type { ListDefinition, ListRowsContext } from "./index.server";

const logger = getLogger("erp", "list-registry");
import { Permissions } from "@carbon/database/access";
import { searchList } from "./index.server";

/** Each row's MFA status, for the column shown when the company requires it.
 *  The route reads the same RPC once for the table. */
async function withMfaStatus<T extends { id?: string | null }>(
  rows: T[],
  { client, companyId }: ListRowsContext
) {
  const enrolled = await getUsersWithVerifiedMfa(client, companyId);
  if (enrolled.error) {
    // As the route does: a missing status must not stop the whole export.
    logger.error("Failed to load MFA status for an employee export", {
      companyId,
      error: enrolled.error
    });
    return rows;
  }
  const ids = new Set(
    ((enrolled.data ?? []) as { userId: string }[]).map((row) => row.userId)
  );
  return rows.map((row) => ({
    ...row,
    mfa: row.id && ids.has(row.id) ? "Enabled" : "Not set up"
  }));
}

export const employeeAccountsList: ListDefinition<
  NonNullable<Awaited<ReturnType<typeof getEmployees>>["data"]>[number]
> = {
  ...searchList({
    key: "employee-accounts",
    gate: Permissions.Users.Accounts.View,
    paging: EMPLOYEES_PAGING,
    service: getEmployees
  }),
  exportRows: withMfaStatus,
  exportValues: { mfa: (row: Record<string, unknown>) => row.mfa }
};

export const employeeTypesList = searchList({
  key: "employee-types",
  gate: Permissions.Users.EmployeeTypes.View,
  paging: EMPLOYEE_TYPES_PAGING,
  service: getEmployeeTypes
});

export const consoleOperatorsList = searchList({
  key: "console-operators",
  gate: Permissions.Users.Operators.View,
  paging: CONSOLE_OPERATORS_PAGING,
  service: getConsoleOperators
});

/** The users lists. Each entry follows `sales.server.ts`. */
export const usersLists: Record<string, ListDefinition> = {
  [employeeAccountsList.key]: employeeAccountsList,
  [employeeTypesList.key]: employeeTypesList,
  [consoleOperatorsList.key]: consoleOperatorsList
};
