// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { data, useParams } from "react-router";
import { useRouteData } from "~/hooks";
import { supplierValidator } from "~/modules/purchasing/purchasing.models";
import { upsertSupplier } from "~/modules/purchasing/purchasing.service";
import type { SupplierDetail } from "~/modules/purchasing/types";
import SupplierForm from "~/modules/purchasing/ui/Supplier/SupplierForm";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, userId } = await authorize(
    request,
    Permissions.Purchasing.Suppliers.Create
  );

  const formData = await request.formData();

  const validation = await validator(supplierValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;

  if (!id) {
    throw redirect(
      path.to.suppliers,
      await flash(request, error(null, "Failed to update supplier"))
    );
  }

  const update = await upsertSupplier(client, {
    id,
    ...d,
    updatedBy: userId,
    customFields: setCustomFields(formData)
  });
  if (update.error) {
    throw redirect(
      path.to.suppliers,
      await flash(request, error(update.error, "Failed to update supplier"))
    );
  }

  return data(null, await flash(request, success("Updated supplier")));
}

export default function SupplierEditRoute() {
  const { supplierId } = useParams();
  if (!supplierId) throw new Error("Could not find supplierId");
  const routeData = useRouteData<{ supplier: SupplierDetail }>(
    path.to.supplier(supplierId)
  );

  if (!routeData?.supplier) return null;

  const initialValues = {
    ...routeData.supplier,
    id: routeData?.supplier?.id ?? undefined,
    readableId: routeData?.supplier?.readableId ?? undefined,
    name: routeData?.supplier?.name ?? "",
    supplierTypeId: routeData?.supplier?.supplierTypeId ?? undefined,
    supplierStatus: routeData?.supplier?.status as "Active",
    supplierStageId: routeData?.supplier?.supplierStageId ?? undefined,
    accountManagerId: routeData?.supplier?.accountManagerId ?? undefined,
    currencyCode: routeData?.supplier?.currencyCode ?? undefined,
    partNumberDisplay: routeData?.supplier?.partNumberDisplay ?? undefined,
    website: routeData?.supplier?.website ?? "",
    purchasingContactId: routeData?.supplier?.purchasingContactId ?? undefined,
    defaultCc: routeData?.supplier?.defaultCc ?? [],
    ...getCustomFields(routeData?.supplier?.customFields)
  };

  return <SupplierForm key={initialValues.id} initialValues={initialValues} />;
}
