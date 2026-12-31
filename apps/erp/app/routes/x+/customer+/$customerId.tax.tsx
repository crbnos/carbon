// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import {
  type Authorized,
  authorize,
  type Caller
} from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { suggestTaxCodes } from "~/modules/accounting/accounting.service";
import { customerTaxValidator } from "~/modules/sales/sales.models";
import { updateCustomerTax } from "~/modules/sales/sales.service";
import { CustomerTaxForm } from "~/modules/sales/ui/Customer";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Sales.Customers.View
  );

  const { customerId } = params;
  if (!customerId) throw new Error("Could not find customerId");

  const [customerTax, suggestedTaxCode] = await Promise.all([
    api.sales.getCustomerTax({ customerId }),
    getSuggestedTaxCode(api, client, companyId, customerId)
  ]);

  if (customerTax.error || !customerTax.data) {
    throw redirect(
      path.to.customer(customerId),
      await flash(
        request,
        error(customerTax.error, "Failed to load customer tax information")
      )
    );
  }

  return {
    customerTax: customerTax.data,
    suggestedTaxCode
  };
}

/**
 * The first active tax code that matches the customer's address: the default
 * ship-to location, else the customer's first location. A suggestion only —
 * the user confirms it.
 */
async function getSuggestedTaxCode(
  api: Authorized<Caller>["api"],
  client: Caller["client"],
  companyId: string,
  customerId: string
) {
  const shipping = await api.sales.getCustomerShipping({ customerId });
  const shippingLocationId = shipping.data?.shippingCustomerLocationId;
  const address = shippingLocationId
    ? (
        await api.sales.getCustomerLocation({
          customerLocationId: shippingLocationId
        })
      ).data?.address
    : ((await api.sales.getCustomerLocations({ customerId })).data?.[0]
        ?.address ?? null);
  const countryCode = address?.country?.alpha2 ?? null;
  if (!countryCode) return null;

  const suggestions = await suggestTaxCodes(client, companyId, {
    countryCode,
    state: address?.stateProvince || null
  });
  return suggestions.data?.[0] ?? null;
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Sales.Customers.Edit
  );

  const { customerId } = params;
  if (!customerId) throw new Error("Could not find customerId");

  const formData = await request.formData();
  const validation = await validator(customerTaxValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const taxExemptionCertificatePath =
    formData.get("taxExemptionCertificatePath")?.toString() || null;

  const update = await updateCustomerTax(client, {
    ...validation.data,
    customerId,
    taxExemptionCertificatePath,
    companyId,
    updatedBy: userId
  });
  if (update.error) {
    throw redirect(
      path.to.customer(customerId),
      await flash(
        request,
        error(update.error, "Failed to update customer tax information")
      )
    );
  }

  throw redirect(
    path.to.customerTax(customerId),
    await flash(request, success("Updated customer tax information"))
  );
}

export default function CustomerTaxRoute() {
  const { customerTax, suggestedTaxCode } = useLoaderData<typeof loader>();
  const initialValues = {
    customerId: customerTax?.customerId ?? "",
    taxId: customerTax?.taxId ?? "",
    vatNumber: customerTax?.vatNumber ?? "",
    eori: customerTax?.eori ?? "",
    taxExempt: customerTax?.taxExempt ?? false,
    taxExemptionReason: customerTax?.taxExemptionReason ?? undefined,
    taxExemptionCertificateNumber:
      customerTax?.taxExemptionCertificateNumber ?? "",
    taxExemptionCertificatePath:
      customerTax?.taxExemptionCertificatePath ?? null,
    taxCodeId: customerTax?.taxCodeId ?? undefined
  };

  return (
    <CustomerTaxForm
      initialValues={initialValues}
      suggestedTaxCode={suggestedTaxCode}
    />
  );
}
