// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow, respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { RecordOutlet, VStack } from "@carbon/react";
import { msg } from "@lingui/core/macro";
import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useMatch } from "react-router";
import type { z } from "zod";
import {
  type bankStatementFormValidator,
  bankStatementImportKey
} from "~/modules/accounting/accounting.models";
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

type StatementDraft = {
  name: string;
  input: Pick<
    z.infer<typeof bankStatementFormValidator>,
    "content" | "bankAccountId" | "format" | "csvMapping"
  >;
};

export type StatementDraftContext = [
  StatementDraft | undefined,
  (draft: StatementDraft | undefined) => void
];

// A network retry remounts the import route. Keep its input only while the
// drawer route is active, and never restore a confirmation or submit intent.
function StatementOutlet() {
  const draft = useState<StatementDraft>();
  return <RecordOutlet context={draft} />;
}

export default function BankAccountsRoute() {
  const { accounts } = useLoaderData<typeof loader>();
  const importing = useMatch(path.to.importBankStatement);
  return (
    <VStack spacing={0} className="h-full">
      {importing && <StatementOutlet />}
      <BankAccountsTable data={accounts} />
      {!importing && <RecordOutlet />}
    </VStack>
  );
}
