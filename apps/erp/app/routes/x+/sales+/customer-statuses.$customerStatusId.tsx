// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { asColor } from "@carbon/utils/color";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, useLoaderData } from "react-router";
import { customerStatusValidator } from "~/modules/sales/sales.models";
import { upsertCustomerStatus } from "~/modules/sales/sales.service";
import CustomerStatusForm from "~/modules/sales/ui/CustomerStatuses/CustomerStatusForm";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Sales.Statuses.View);

  const { customerStatusId } = params;
  if (!customerStatusId) throw notFound("customerStatusId not found");

  const customerStatus = await api.sales.getCustomerStatus({
    customerStatusId
  });

  if (customerStatus.error) {
    throw redirect(
      path.to.customerStatuses,
      await flash(
        request,
        error(customerStatus.error, "Failed to get customer status")
      )
    );
  }

  return {
    customerStatus: customerStatus.data
  };
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, userId } = await authorize(
    request,
    Permissions.Sales.Statuses.Edit
  );

  const formData = await request.formData();
  const validation = await validator(customerStatusValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;
  if (!id) throw new Error("id not found");

  const updateCustomerStatus = await upsertCustomerStatus(client, {
    id,
    ...d,
    updatedBy: userId,
    customFields: setCustomFields(formData)
  });

  if (updateCustomerStatus.error) {
    return data(
      {},
      await flash(
        request,
        error(updateCustomerStatus.error, "Failed to update customer status")
      )
    );
  }

  throw redirect(
    path.to.customerStatuses,
    await flash(request, success("Updated customer status"))
  );
}

export default function EditCustomerStatusesRoute() {
  const { customerStatus } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();

  const initialValues = {
    id: customerStatus.id ?? undefined,
    name: customerStatus.name ?? "",
    color: asColor(customerStatus.color),
    ...getCustomFields(customerStatus.customFields)
  };

  return (
    <CustomerStatusForm
      key={initialValues.id}
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
