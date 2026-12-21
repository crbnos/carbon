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
import { purchaseReturnOrderValidator } from "~/modules/purchasing/purchasing.models";
import { insertPurchaseReturnOrder } from "~/modules/purchasing/purchasing.service";
import { PurchaseReturnOrderForm } from "~/modules/purchasing/ui/PurchaseReturnOrders";
import { requireCompanyRecord } from "~/modules/shared/shared.service";
import { setCustomFields } from "~/utils/form";
import type { Handle } from "~/utils/handle";
import { newRecordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

export const meta = newRecordMeta("Supplier Return");

export const handle: Handle = {
  breadcrumb: msg`Supplier Returns`,
  to: path.to.purchaseReturnOrders
};

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, companyGroupId, userId } = await authorize(
    request,
    Permissions.Purchasing.Returns.Create,
    { bypassRls: true }
  );

  const formData = await request.formData();
  const validation = await validator(purchaseReturnOrderValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id: _id, status: _status, ...data } = validation.data;

  // bypassRls hands back the service role, and insertPurchaseReturnOrder reads
  // the supplier by this form id to copy its defaults.
  await Promise.all([
    requireCompanyRecord(client, "supplier", companyId, {
      id: data.supplierId
    }),
    data.supplierLocationId
      ? requireCompanyRecord(client, "supplierLocation", companyId, {
          id: data.supplierLocationId
        })
      : null,
    data.supplierContactId
      ? requireCompanyRecord(client, "supplierContact", companyId, {
          id: data.supplierContactId
        })
      : null,
    data.locationId
      ? requireCompanyRecord(client, "location", companyId, {
          id: data.locationId
        })
      : null,
    data.purchaseOrderId
      ? requireCompanyRecord(client, "purchaseOrder", companyId, {
          id: data.purchaseOrderId
        })
      : null
  ]);

  const result = await insertPurchaseReturnOrder(client, {
    ...data,
    purchaseReturnOrderId: data.purchaseReturnOrderId || undefined,
    companyId,
    companyGroupId,
    createdBy: userId,
    customFields: setCustomFields(formData, { isCreate: true })
  });

  if (result.error || !result.data) {
    throw redirect(
      path.to.purchaseReturnOrders,
      await flash(
        request,
        error(result.error, "Failed to insert purchase return order")
      )
    );
  }

  throw redirect(path.to.purchaseReturnOrderDetails(result.data.id));
}

export default function PurchaseReturnOrderNewRoute() {
  const [params] = useUrlParams();
  const supplierId = params.get("supplierId");
  const purchaseOrderId = params.get("purchaseOrderId");
  const { company, defaults } = useUser();
  const companyToday = useCompanyToday();

  const initialValues = {
    id: undefined,
    purchaseReturnOrderId: undefined,
    supplierId: supplierId ?? "",
    purchaseOrderId: purchaseOrderId ?? undefined,
    orderDate: companyToday,
    expirationDate: "",
    status: "Draft" as const,
    currencyCode: company?.baseCurrencyCode ?? "USD",
    locationId: defaults?.locationId ?? ""
  };

  return (
    <NewRecordPage>
      <PurchaseReturnOrderForm initialValues={initialValues} />
    </NewRecordPage>
  );
}
