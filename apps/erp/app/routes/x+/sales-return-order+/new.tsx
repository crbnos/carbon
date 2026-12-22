// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import type { ActionFunctionArgs } from "react-router";
import { NewRecordPage } from "~/components/NewRecordPage";
import { useCompanyToday, useUrlParams, useUser } from "~/hooks";
import { salesReturnOrderValidator } from "~/modules/sales/sales.models";
import { insertSalesReturnOrder } from "~/modules/sales/sales.service";
import { SalesReturnOrderForm } from "~/modules/sales/ui/SalesReturnOrders";
import { requireCompanyRecord } from "~/modules/shared/shared.service";
import { setCustomFields } from "~/utils/form";
import type { Handle } from "~/utils/handle";
import { newRecordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

export const meta = newRecordMeta("RMA");

export const handle: Handle = {
  breadcrumb: msg`RMAs`,
  to: path.to.salesReturnOrders
};

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, companyGroupId, userId } = await authorize(
    request,
    Permissions.Sales.Returns.Create,
    { bypassRls: true }
  );

  const formData = await request.formData();
  const validation = await validator(salesReturnOrderValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id: _id, status: _status, ...data } = validation.data;

  // bypassRls hands back the service role, and insertSalesReturnOrder reads
  // the customer by this form id to copy its defaults.
  await Promise.all([
    requireCompanyRecord(client, "customer", companyId, {
      id: data.customerId
    }),
    data.customerLocationId
      ? requireCompanyRecord(client, "customerLocation", companyId, {
          id: data.customerLocationId
        })
      : null,
    data.customerContactId
      ? requireCompanyRecord(client, "customerContact", companyId, {
          id: data.customerContactId
        })
      : null,
    data.locationId
      ? requireCompanyRecord(client, "location", companyId, {
          id: data.locationId
        })
      : null,
    data.salesOrderId
      ? requireCompanyRecord(client, "salesOrder", companyId, {
          id: data.salesOrderId
        })
      : null
  ]);

  const result = await insertSalesReturnOrder(client, {
    ...data,
    salesReturnOrderId: data.salesReturnOrderId || undefined,
    companyId,
    companyGroupId,
    createdBy: userId,
    customFields: setCustomFields(formData, { isCreate: true })
  });

  if (result.error || !result.data) {
    throw redirect(
      path.to.salesReturnOrders,
      await flash(
        request,
        error(result.error, "Failed to insert sales return order")
      )
    );
  }

  throw redirect(path.to.salesReturnOrderDetails(result.data.id));
}

export default function SalesReturnOrderNewRoute() {
  const [params] = useUrlParams();
  const customerId = params.get("customerId");
  const salesOrderId = params.get("salesOrderId");
  const { company, defaults } = useUser();
  const companyToday = useCompanyToday();

  const initialValues = {
    id: undefined,
    salesReturnOrderId: undefined,
    customerId: customerId ?? "",
    salesOrderId: salesOrderId ?? undefined,
    orderDate: companyToday,
    expirationDate: "",
    status: "Draft" as const,
    currencyCode: company?.baseCurrencyCode ?? "USD",
    locationId: defaults?.locationId ?? ""
  };

  return (
    <NewRecordPage>
      <SalesReturnOrderForm initialValues={initialValues} />
    </NewRecordPage>
  );
}
