// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { RecordOutlet, VStack } from "@carbon/react";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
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

export default function BankAccountsRoute() {
  const { accounts } = useLoaderData<typeof loader>();
  return (
    <VStack spacing={0} className="h-full">
      <BankAccountsTable data={accounts} />
      <RecordOutlet />
    </VStack>
  );
}
