// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { data, useParams } from "react-router";
import { useCompanySettings } from "~/hooks";
import {
  CUSTOMER_CONTACT_EMAIL_REQUIRED,
  customerContactValidator
} from "~/modules/sales/sales.models";
import { insertCustomerContact } from "~/modules/sales/sales.service";
import { CustomerContactForm } from "~/modules/sales/ui/Customer";
import { requireCompanyRecord } from "~/modules/shared/shared.service";
import { getDatabaseClient } from "~/services/database.server";
import { setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId } = await authorize(
    request,
    Permissions.Sales.Customers.Create
  );

  const client = getCarbonServiceRole();

  const { customerId } = params;
  if (!customerId) throw notFound("customerId not found");

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const validation = await validator(customerContactValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, contactId, customerLocationId, ...contact } = validation.data;

  // The contact is written through the service role: the customer in the URL
  // (and the location on the form) must belong to this company.
  await Promise.all([
    requireCompanyRecord(client, "customer", companyId, { id: customerId }),
    customerLocationId
      ? requireCompanyRecord(client, "customerLocation", companyId, {
          id: customerLocationId,
          customerId
        })
      : null
  ]);

  const createCustomerContact = await insertCustomerContact(
    getDatabaseClient(),
    {
      customerId,
      companyId,
      contact,
      customerLocationId,
      customFields: setCustomFields(formData, { isCreate: true })
    }
  );
  if (
    createCustomerContact.error?.message === CUSTOMER_CONTACT_EMAIL_REQUIRED
  ) {
    return validationError({
      fieldErrors: { email: CUSTOMER_CONTACT_EMAIL_REQUIRED }
    });
  }

  if (createCustomerContact.error) {
    return modal
      ? data(
          error(
            createCustomerContact.error,
            "Failed to create customer contact"
          ),
          {
            status: 400
          }
        )
      : redirect(
          path.to.customerContacts(customerId),
          await flash(
            request,
            error(
              createCustomerContact.error,
              "Failed to create customer contact"
            )
          )
        );
  }

  return modal
    ? data(createCustomerContact, { status: 201 })
    : redirect(
        path.to.customerContacts(customerId),
        await flash(request, success("Customer contact created"))
      );
}

export default function CustomerContactsNewRoute() {
  const { customerId } = useParams();
  if (!customerId) throw new Error("customerId not found");
  const dialog = useRouteDialog(path.to.customerContacts(customerId));
  const companySettings = useCompanySettings();

  const initialValues = {
    firstName: "",
    lastName: "",
    email: ""
  };

  return (
    <CustomerContactForm
      requireEmail={!!companySettings?.requireCustomerContactEmail}
      customerId={customerId}
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
