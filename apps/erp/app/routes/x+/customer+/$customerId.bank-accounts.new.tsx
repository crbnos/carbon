// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { data, useParams } from "react-router";
import { useUser } from "~/hooks";
import { customerBankAccountValidator } from "~/modules/sales/sales.models";
import { upsertCustomerBankAccount } from "~/modules/sales/sales.service";
import CustomerBankAccountForm from "~/modules/sales/ui/Customer/CustomerBankAccountForm";
import { getDatabaseClient } from "~/services/database.server";
import { setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId } = await authorize(
    request,
    Permissions.Accounting.BankAccounts.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const { customerId } = params;
  if (!customerId) throw notFound("customerId not found");

  const validation = await validator(customerBankAccountValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...rest } = validation.data;

  let created: { id: string };
  try {
    // customerId and companyId come from the URL and the session, never from the
    // form body.
    created = await upsertCustomerBankAccount(getDatabaseClient(), {
      ...rest,
      customerId,
      companyId,
      createdBy: userId,
      customFields: setCustomFields(formData, { isCreate: true })
    });
  } catch (err) {
    if (modal) {
      return data(
        { error: "Failed to create customer bank account" },
        { status: 500 }
      );
    }
    throw redirect(
      path.to.customerBankAccounts(customerId),
      await flash(request, error(err, "Failed to create customer bank account"))
    );
  }

  return modal
    ? data(created, { status: 201 })
    : redirect(
        path.to.customerBankAccounts(customerId),
        await flash(request, success("Customer bank account created"))
      );
}

export default function NewCustomerBankAccountRoute() {
  const { company } = useUser();
  const { customerId } = useParams();
  if (!customerId) throw new Error("customerId not found");
  const dialog = useRouteDialog(path.to.customerBankAccounts(customerId));

  const initialValues = {
    customerId,
    name: "",
    accountHolderName: "",
    bankName: "",
    bankAddress: "",
    countryCode: company?.countryCode ?? "",
    currencyCode: company?.baseCurrencyCode ?? "",
    accountNumber: "",
    bankCode: "",
    swiftBic: "",
    notes: ""
  };

  return (
    <CustomerBankAccountForm
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
