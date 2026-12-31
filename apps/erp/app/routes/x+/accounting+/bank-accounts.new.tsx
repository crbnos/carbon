// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { holdsGate, Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { bankAccountFormValidator } from "~/modules/accounting/accounting.models";
import BankAccountForm from "~/modules/accounting/ui/BankAccounts/BankAccountForm";
import { newRecordMeta } from "~/utils/meta";
import { getParams, path } from "~/utils/path";

export const meta = newRecordMeta("Bank Account");

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Accounting.CompanyBankAccounts.Create);
  return null;
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(bankAccountFormValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api, permissions, companyId } = await authorize(args.request);
  const result = await api.accounting.upsertBankAccount({
    ...input.data,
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
    { message: "Bank account created" }
  );
}

export default function NewBankAccountRoute() {
  const dialog = useRouteDialog(path.to.companyBankAccounts);
  return <BankAccountForm open={dialog.open} onClose={dialog.close} />;
}
