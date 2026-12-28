// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow, respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { RecordOutlet, VStack } from "@carbon/react";
import { msg } from "@lingui/core/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { bankStatementImportKey } from "~/modules/accounting/accounting.models";
import BankAccountsTable from "~/modules/accounting/ui/BankAccounts/BankAccountsTable";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Bank Accounts`,
  to: path.to.companyBankAccounts
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Accounting.CompanyBankAccounts.View
  );
  return { accounts: dataOrThrow(await api.accounting.getBankAccounts({})) };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(bankStatementImportKey).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.accounting.deleteBankStatementImport(input.data);
  return respond(args.request, result).redirect(path.to.companyBankAccounts, {
    message: "Statement import removed",
    onError: path.to.importBankStatement
  });
}

export default function BankAccountsRoute() {
  const { accounts } = useLoaderData<typeof loader>();
  return (
    <VStack spacing={0} className="h-full">
      <BankAccountsTable data={accounts} />
      <RecordOutlet />
    </VStack>
  );
}
