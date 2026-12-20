// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { upsertCustomerPortal } from "@carbon/ee/customer-portals.server";
import { requireFeature } from "@carbon/ee/plan.server";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { customerPortalValidator } from "~/modules/sales/sales.models";
import {
  customerPortalExpiresAt,
  customerPortalExpiryRefused
} from "~/modules/sales/sales.utils";
import CustomerPortalForm from "~/modules/sales/ui/CustomerPortals/CustomerPortalForm.ee";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";
import { getParams, path, requestReferrer } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Sales.Portals.Create);

  return null;
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(
    request,
    Permissions.Sales.Portals.Create
  );

  await requireFeature({
    request,
    companyId,
    feature: "CUSTOMER_PORTALS",
    redirectTo: path.to.customerPortals
  });

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const validation = await validator(customerPortalValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { customerId, expiresOn } = validation.data;
  const timeZone = await getCompanyTimeZone(client, companyId);
  const expiresAt = customerPortalExpiresAt(expiresOn, timeZone);
  if (customerPortalExpiryRefused(expiresAt, null, datetime.timestamp())) {
    return validationError({
      fieldErrors: { expiresOn: "Choose a day after today" }
    });
  }

  const insertCustomerPortal = await upsertCustomerPortal(client, companyId, {
    documentType: "Customer",
    documentId: customerId,
    customerId,
    expiresAt
  });

  if (insertCustomerPortal.error) {
    return modal
      ? insertCustomerPortal
      : redirect(
          requestReferrer(request) ??
            `${path.to.customerPortals}?${getParams(request)}`,
          await flash(
            request,
            error(
              insertCustomerPortal.error,
              "Failed to create customer portal"
            )
          )
        );
  }

  return modal
    ? insertCustomerPortal
    : redirect(
        `${path.to.customerPortals}?${getParams(request)}`,
        await flash(request, success("Customer portal created"))
      );
}

export default function NewCustomerPortalRoute() {
  const dialog = useRouteDialog();
  const initialValues = {
    customerId: ""
  };

  return (
    <CustomerPortalForm
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
