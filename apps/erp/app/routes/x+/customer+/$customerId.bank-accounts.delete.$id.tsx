// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs } from "react-router";
import { useParams } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import { useRouteData } from "~/hooks";
import { deleteCustomerBankAccount } from "~/modules/sales/sales.service";
import type { CustomerBankAccount } from "~/modules/sales/types";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client } = await authorize(
    request,
    Permissions.Accounting.BankAccounts.Full
  );

  const { customerId, id } = params;
  if (!customerId) throw new Error("Could not find customerId");
  if (!id) throw new Error("Could not find id");

  const remove = await deleteCustomerBankAccount(client, id);

  if (remove.error) {
    throw redirect(
      path.to.customerBankAccounts(customerId),
      await flash(
        request,
        error(remove.error, "Failed to delete customer bank account")
      )
    );
  }

  return redirect(path.to.customerBankAccounts(customerId));
}

export default function DeleteCustomerBankAccountRoute() {
  const dialog = useRouteDialog();
  const { t } = useLingui();
  const { customerId, id } = useParams();
  if (!customerId) throw new Error("Could not find customerId");
  if (!id) throw new Error("Could not find id");

  const routeData = useRouteData<{ bankAccounts: CustomerBankAccount[] }>(
    path.to.customerBankAccounts(customerId)
  );

  const bankAccount = routeData?.bankAccounts.find(
    (account) => account.id === id
  );
  if (!bankAccount) throw new Error("Could not find bank account");

  return (
    <ConfirmDelete
      action={path.to.deleteCustomerBankAccount(customerId, id)}
      isOpen={dialog.open}
      name={bankAccount.name}
      text={t`Are you sure you want to permanently delete this bank account?`}
      onCancel={dialog.close}
    />
  );
}
