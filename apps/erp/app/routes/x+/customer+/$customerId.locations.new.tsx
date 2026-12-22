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
import { customerLocationValidator } from "~/modules/sales/sales.models";
import { insertCustomerLocation } from "~/modules/sales/sales.service";
import { CustomerLocationForm } from "~/modules/sales/ui/Customer";
import { setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(
    request,
    Permissions.Sales.Customers.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const { customerId } = params;
  if (!customerId) throw notFound("customerId not found");

  const validation = await validator(customerLocationValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, addressId, name, taxCodeId, ...address } = validation.data;

  const createCustomerLocation = await insertCustomerLocation(client, {
    customerId,
    companyId,
    name,
    address,
    taxCodeId: taxCodeId ?? null,
    customFields: setCustomFields(formData, { isCreate: true })
  });
  if (createCustomerLocation.error) {
    return modal
      ? createCustomerLocation
      : redirect(
          path.to.customerLocations(customerId),
          await flash(
            request,
            error(
              createCustomerLocation.error,
              "Failed to create customer location"
            )
          )
        );
  }

  return modal
    ? data(createCustomerLocation, { status: 201 })
    : redirect(
        path.to.customerLocations(customerId),
        await flash(request, success("Customer location created"))
      );
}

export default function CustomerLocationsNewRoute() {
  const { company } = useUser();
  const { customerId } = useParams();
  if (!customerId) throw new Error("customerId not found");
  const dialog = useRouteDialog(path.to.customerLocations(customerId));

  const initialValues = {
    name: "",
    countryCode: company?.countryCode ?? ""
  };

  return (
    <CustomerLocationForm
      initialValues={initialValues}
      customerId={customerId}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
