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
import { customerTypeValidator } from "~/modules/sales/sales.models";
import { upsertCustomerType } from "~/modules/sales/sales.service";
import { CustomerTypeForm } from "~/modules/sales/ui/CustomerTypes";
import { setCustomFields } from "~/utils/form";
import { getParams, path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Sales.Types.Create);

  return null;
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Sales.Types.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const validation = await validator(customerTypeValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;

  const insertCustomerType = await upsertCustomerType(client, {
    ...d,
    companyId,
    createdBy: userId,
    customFields: setCustomFields(formData, { isCreate: true })
  });
  if (insertCustomerType.error) {
    return modal
      ? insertCustomerType
      : redirect(
          `${path.to.customerTypes}?${getParams(request)}`,
          await flash(
            request,
            error(insertCustomerType.error, "Failed to insert customer type")
          )
        );
  }

  return modal
    ? insertCustomerType
    : redirect(
        `${path.to.customerTypes}?${getParams(request)}`,
        await flash(request, success("Customer type created"))
      );
}

export default function NewCustomerTypesRoute() {
  const dialog = useRouteDialog();
  const initialValues = {
    name: ""
  };

  return (
    <CustomerTypeForm
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
