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
import { supplierBankAccountValidator } from "~/modules/purchasing/purchasing.models";
import { upsertSupplierBankAccount } from "~/modules/purchasing/purchasing.service";
import SupplierBankAccountForm from "~/modules/purchasing/ui/Supplier/SupplierBankAccountForm";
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

  const { supplierId } = params;
  if (!supplierId) throw notFound("supplierId not found");

  const validation = await validator(supplierBankAccountValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...rest } = validation.data;

  let created: { id: string };
  try {
    // supplierId and companyId come from the URL and the session, never from the
    // form body.
    created = await upsertSupplierBankAccount(getDatabaseClient(), {
      ...rest,
      supplierId,
      companyId,
      createdBy: userId,
      customFields: setCustomFields(formData, { isCreate: true })
    });
  } catch (err) {
    if (modal) {
      return data(
        { error: "Failed to create supplier bank account" },
        { status: 500 }
      );
    }
    throw redirect(
      path.to.supplierBankAccounts(supplierId),
      await flash(request, error(err, "Failed to create supplier bank account"))
    );
  }

  return modal
    ? data(created, { status: 201 })
    : redirect(
        path.to.supplierBankAccounts(supplierId),
        await flash(request, success("Supplier bank account created"))
      );
}

export default function NewSupplierBankAccountRoute() {
  const { company } = useUser();
  const { supplierId } = useParams();
  if (!supplierId) throw new Error("supplierId not found");
  const dialog = useRouteDialog(path.to.supplierBankAccounts(supplierId));

  const initialValues = {
    supplierId,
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
    <SupplierBankAccountForm
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
