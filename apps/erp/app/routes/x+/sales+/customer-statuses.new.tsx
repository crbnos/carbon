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
import { customerStatusValidator } from "~/modules/sales/sales.models";
import { upsertCustomerStatus } from "~/modules/sales/sales.service";
import CustomerStatusForm from "~/modules/sales/ui/CustomerStatuses/CustomerStatusForm";
import { setCustomFields } from "~/utils/form";
import { getParams, path, requestReferrer } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Sales.Statuses.Create);

  return null;
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Sales.Statuses.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const validation = await validator(customerStatusValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;

  const insertCustomerStatus = await upsertCustomerStatus(client, {
    ...d,
    companyId,
    createdBy: userId,
    customFields: setCustomFields(formData, { isCreate: true })
  });
  if (insertCustomerStatus.error) {
    return modal
      ? insertCustomerStatus
      : redirect(
          requestReferrer(request) ??
            `${path.to.customerStatuses}?${getParams(request)}`,
          await flash(
            request,
            error(
              insertCustomerStatus.error,
              "Failed to insert customer status"
            )
          )
        );
  }

  return modal
    ? insertCustomerStatus
    : redirect(
        `${path.to.customerStatuses}?${getParams(request)}`,
        await flash(request, success("Customer status created"))
      );
}

export default function NewCustomerStatusesRoute() {
  const dialog = useRouteDialog();
  const initialValues = {
    name: ""
  };

  return (
    <CustomerStatusForm
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
