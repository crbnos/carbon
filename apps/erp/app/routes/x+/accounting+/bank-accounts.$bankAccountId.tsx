// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { holdsGate, Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useParams } from "react-router";
import { useRouteData } from "~/hooks";
import { bankAccountFormValidator } from "~/modules/accounting/accounting.models";
import BankAccountForm from "~/modules/accounting/ui/BankAccounts/BankAccountForm";
import { getParams, path } from "~/utils/path";
import type { loader as accountsLoader } from "./bank-accounts";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Accounting.CompanyBankAccounts.Edit);
  return null;
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(bankAccountFormValidator).request(args, {
    params: ["bankAccountId"]
  });
  if ("invalid" in input) return input.invalid;
  const { api, permissions, companyId } = await authorize(args.request);
  const result = await api.accounting.upsertBankAccount({
    ...input.data,
    id: input.params.bankAccountId,
    reconciliationRequired: holdsGate(
      permissions,
      Permissions.Accounting.CompanyBankAccounts.Full,
      companyId
    )
      ? input.data.reconciliationRequired
      : undefined
  });
  return respond(args.request, result).redirect(
    `${path.to.companyBankAccounts}?${getParams(args.request)}`,
    { message: "Bank account updated" }
  );
}

export default function EditBankAccountRoute() {
  const { bankAccountId } = useParams();
  const data = useRouteData<Awaited<ReturnType<typeof accountsLoader>>>(
    path.to.companyBankAccounts
  );
  const dialog = useRouteDialog(path.to.companyBankAccounts);
  const account = data?.accounts.find((row) => row.id === bankAccountId);
  if (!account) throw notFound("Bank account not found");
  return (
    <BankAccountForm
      key={account.id}
      account={account}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
