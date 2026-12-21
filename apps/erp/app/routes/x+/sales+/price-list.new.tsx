// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import {
  priceOverrideBreaksValidator,
  priceOverrideValidator
} from "~/modules/sales/sales.models";
import { upsertCustomerItemPriceOverride } from "~/modules/sales/sales.service";
import PriceOverrideForm from "~/modules/sales/ui/Pricing/PriceOverrideForm";
import {
  getCompanyTimeZone,
  requireCompanyRecord
} from "~/modules/shared/shared.service";
import { getDatabaseClient } from "~/services/database.server";
import { getParams, path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Sales.PriceLists.Create
  );

  const url = new URL(request.url);
  const customerId = url.searchParams.get("customerId") ?? undefined;
  const customerTypeId = url.searchParams.get("customerTypeId") ?? undefined;
  const initialScope: "customer" | "customerType" | "all" | undefined =
    customerId
      ? "customer"
      : customerTypeId
        ? "customerType"
        : url.searchParams.get("scope") === "all"
          ? "all"
          : undefined;
  return {
    initial: {
      customerId,
      customerTypeId,
      itemId: url.searchParams.get("itemId") ?? "",
      validFrom:
        url.searchParams.get("validFrom") ??
        datetime.today(await getCompanyTimeZone(client, companyId)).toString()
    },
    initialScope
  };
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId } = await authorize(
    request,
    Permissions.Sales.PriceLists.Create
  );

  const formData = await request.formData();
  const validation = await validator(priceOverrideValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }
  const breaksRaw = formData.get("breaks");
  let breaksParsed: unknown;
  try {
    breaksParsed = breaksRaw ? JSON.parse(String(breaksRaw)) : [];
  } catch {
    return validationError({
      fieldErrors: { breaks: "Breaks must be valid JSON" }
    });
  }
  const breaksResult = priceOverrideBreaksValidator.safeParse(breaksParsed);
  if (!breaksResult.success) {
    return validationError({
      fieldErrors: {
        breaks:
          breaksResult.error.issues[0]?.message ?? "Invalid breaks payload"
      }
    });
  }
  const breaks = breaksResult.data;

  const {
    customerId,
    customerTypeId,
    allCustomers,
    itemId,
    active,
    applyRulesOnTop,
    notes,
    validFrom,
    validTo
  } = validation.data;

  // The override is written through Kysely (RLS bypassed) and references the
  // item, customer and customer type by the form's ids.
  const serviceRole = getCarbonServiceRole();
  await Promise.all([
    requireCompanyRecord(serviceRole, "item", companyId, { id: itemId }),
    customerId
      ? requireCompanyRecord(serviceRole, "customer", companyId, {
          id: customerId
        })
      : null,
    customerTypeId
      ? requireCompanyRecord(serviceRole, "customerType", companyId, {
          id: customerTypeId
        })
      : null
  ]);

  const result = await upsertCustomerItemPriceOverride(
    getDatabaseClient(),
    companyId,
    userId,
    {
      customerId: customerId || undefined,
      customerTypeId: customerTypeId || undefined,
      allCustomers,
      itemId,
      breaks,
      active,
      applyRulesOnTop,
      notes,
      validFrom,
      validTo
    }
  );

  if (result.error) {
    throw redirect(
      `${path.to.salesPriceList}?${getParams(request)}`,
      await flash(
        request,
        error(result.error, "Failed to create price override")
      )
    );
  }

  throw redirect(
    `${path.to.salesPriceList}?${getParams(request)}`,
    await flash(request, success("Price override created"))
  );
}

export default function NewPriceOverrideRoute() {
  const { initial, initialScope } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();

  return (
    <PriceOverrideForm
      initialValues={{
        itemId: initial.itemId,
        customerId: initial.customerId,
        customerTypeId: initial.customerTypeId,
        allCustomers: initialScope === "all",
        active: true,
        applyRulesOnTop: true,
        validFrom: initial.validFrom
      }}
      initialBreaks={[{ quantity: 1, overridePrice: 0, active: true }]}
      initialScope={initialScope}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
