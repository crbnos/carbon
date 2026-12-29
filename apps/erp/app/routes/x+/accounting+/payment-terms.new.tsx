// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { paymentTermValidator } from "~/modules/accounting/accounting.models";
import { upsertPaymentTerm } from "~/modules/accounting/accounting.service";
import type { PaymentTermCalculationMethod } from "~/modules/accounting/types";
import { PaymentTermForm } from "~/modules/accounting/ui/PaymentTerms";
import { setCustomFields } from "~/utils/form";
import { getParams, path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Accounting.PaymentTerms.Create);

  return null;
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Accounting.PaymentTerms.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const validation = await validator(paymentTermValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...rest } = validation.data;

  const insertPaymentTerm = await upsertPaymentTerm(client, {
    ...rest,
    companyId,
    createdBy: userId,
    customFields: setCustomFields(formData, { isCreate: true })
  });
  if (insertPaymentTerm.error) {
    return data(
      {},
      await flash(
        request,
        error(insertPaymentTerm.error, "Failed to insert payment term")
      )
    );
  }

  return modal
    ? data(insertPaymentTerm, { status: 201 })
    : redirect(
        `${path.to.paymentTerms}?${getParams(request)}`,
        await flash(request, success("Payment term created"))
      );
}

export default function NewPaymentTermsRoute() {
  const dialog = useRouteDialog();
  const initialValues = {
    name: "",
    daysDue: 0,
    daysDiscount: 0,
    discountPercentage: 0,
    calculationMethod: "Net" as PaymentTermCalculationMethod
  };

  return (
    <PaymentTermForm
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
