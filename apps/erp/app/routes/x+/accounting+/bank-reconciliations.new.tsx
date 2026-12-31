// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import type { LoaderFunctionArgs, ActionFunctionArgs } from "react-router";
import { useRouteData } from "~/hooks";
import { bankReconciliationFormValidator } from "~/modules/accounting/accounting.models";
import BankReconciliationForm from "~/modules/accounting/ui/BankReconciliation/BankReconciliationForm";
import { newRecordMeta } from "~/utils/meta";
import { path } from "~/utils/path";
import type { loader as listLoader } from "./bank-reconciliations";

export const meta = newRecordMeta("Bank Reconciliation");

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(
    request,
    Permissions.all(
      Permissions.Accounting.BankReconciliation.Create,
      Permissions.Accounting.CompanyBankAccounts.View,
      Permissions.Accounting.JournalEntries.View
    )
  );
  return null;
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(bankReconciliationFormValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.accounting.createBankReconciliation(input.data);
  if (result.error)
    return respond(args.request, result).redirect(path.to.bankReconciliations);
  return respond(args.request, result).redirect(
    path.to.bankReconciliation(result.data.id, input.data.bankAccountId),
    { message: "Bank reconciliation created" }
  );
}

export default function NewBankReconciliationRoute() {
  const dialog = useRouteDialog();
  const data = useRouteData<Awaited<ReturnType<typeof listLoader>>>(
    path.to.bankReconciliations
  );
  return (
    <BankReconciliationForm
      accounts={data?.accounts ?? []}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
