// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import {
  getSalesRuleAssignmentsForItem,
  getSalesRulesList
} from "@carbon/ee/rules";
import { validationError, validator } from "@carbon/form";
import { RecordOutlet, VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { useRouteData } from "~/hooks";
import { itemUnitSalePriceValidator } from "~/modules/items/items.models";
import { upsertItemUnitSalePrice } from "~/modules/items/items.service";
import type { PartSummary } from "~/modules/items/types";
import {
  CustomerRentalRates,
  ItemRentalRateForm,
  ItemSalePriceForm
} from "~/modules/items/ui/Item";
import CustomerParts from "~/modules/items/ui/Item/CustomerParts";
import { itemRentalRateValidator } from "~/modules/sales/sales.models";
import {
  getCustomerItemRentalRates,
  getItemRentalRate,
  upsertItemRentalRate
} from "~/modules/sales/sales.service";
import { SalesRuleAssignmentsList } from "~/modules/sales/ui/SalesRules";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Parts.Parts.View
  );

  const { itemId } = params;
  if (!itemId) throw new Error("Could not find itemId");

  const [
    partUnitSalePrice,
    customerParts,
    company,
    salesRuleAssignments,
    salesRuleLibrary
  ] = await Promise.all([
    api.items.getItemUnitSalePrice({ id: itemId }),
    api.items.getItemCustomerParts({ itemId }),
    api.settings.getCompany({}),
    getSalesRuleAssignmentsForItem(client, { itemId, companyId }),
    getSalesRulesList(client, companyId)
  ]);

  // The rate ladder is kept per currency; the item page edits the company's
  // base-currency ladder. A user without sales access reads no row (RLS), which
  // renders as an empty ladder.
  const baseCurrencyCode = company.data?.baseCurrencyCode ?? "";
  const [rentalRate, customerRentalRates] = await Promise.all([
    baseCurrencyCode
      ? getItemRentalRate(client, itemId, companyId, baseCurrencyCode)
      : null,
    getCustomerItemRentalRates(client, itemId, companyId)
  ]);

  if (partUnitSalePrice.error) {
    throw redirect(
      path.to.items,
      await flash(
        request,
        error(partUnitSalePrice.error, "Failed to load part unit sale price")
      )
    );
  }

  return {
    partUnitSalePrice: partUnitSalePrice.data,
    customerParts: customerParts.data,
    rentalRate: rentalRate?.data ?? null,
    customerRentalRates: customerRentalRates.data ?? [],
    baseCurrencyCode,
    salesRuleAssignments: salesRuleAssignments.data ?? [],
    salesRuleLibrary: salesRuleLibrary.data ?? [],
    itemId
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Parts.Parts.Edit
  );

  const { itemId } = params;
  if (!itemId) throw new Error("Could not find itemId");

  const formData = await request.formData();

  if (formData.get("intent") === "rentalRate") {
    // itemRentalRate is a sales table (its RLS asks for the sales
    // permissions), and the upsert may insert or update.
    await authorize(request, Permissions.Sales.RentalAgreements.Edit);
    const rentalValidation = await validator(itemRentalRateValidator).validate(
      formData
    );
    if (rentalValidation.error) {
      return validationError(rentalValidation.error);
    }

    const { id: _id, ...rate } = rentalValidation.data;
    const upsertRentalRate = await upsertItemRentalRate(client, {
      ...rate,
      itemId,
      companyId,
      userId
    });
    if (upsertRentalRate.error) {
      throw redirect(
        path.to.partSales(itemId),
        await flash(
          request,
          error(upsertRentalRate.error, "Failed to update rental rates")
        )
      );
    }

    throw redirect(
      path.to.partSales(itemId),
      await flash(request, success("Updated rental rates"))
    );
  }

  const validation = await validator(itemUnitSalePriceValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const updatePartUnitSalePrice = await upsertItemUnitSalePrice(client, {
    ...validation.data,
    companyId,
    itemId,
    updatedBy: userId,
    customFields: setCustomFields(formData)
  });
  if (updatePartUnitSalePrice.error) {
    throw redirect(
      path.to.part(itemId),
      await flash(
        request,
        error(updatePartUnitSalePrice.error, "Failed to update part sale price")
      )
    );
  }

  throw redirect(
    path.to.partSales(itemId),
    await flash(request, success("Updated part sale price"))
  );
}

export default function PartSalesRoute() {
  const {
    customerParts,
    partUnitSalePrice,
    rentalRate,
    customerRentalRates,
    baseCurrencyCode,
    salesRuleAssignments,
    salesRuleLibrary,
    itemId
  } = useLoaderData<typeof loader>();

  // v1 fleet units are serialized, so only a serial-tracked item can be rented.
  const partData = useRouteData<{ partSummary: PartSummary }>(
    path.to.part(itemId)
  );
  const isSerialTracked = partData?.partSummary?.itemTrackingType === "Serial";

  const initialValues = {
    ...partUnitSalePrice,
    laborWarrantyMonths: partUnitSalePrice?.laborWarrantyMonths ?? undefined,
    partsWarrantyMonths: partUnitSalePrice?.partsWarrantyMonths ?? undefined,
    salesUnitOfMeasureCode: partUnitSalePrice?.salesUnitOfMeasureCode ?? "",
    ...getCustomFields(partUnitSalePrice.customFields),
    itemId: itemId
  };

  return (
    <VStack spacing={4} className="p-4">
      <ItemSalePriceForm
        key={initialValues.itemId}
        initialValues={initialValues}
        isSerialTracked={isSerialTracked}
      />
      {isSerialTracked && baseCurrencyCode ? (
        <ItemRentalRateForm
          key={`${itemId}-rental`}
          initialValues={{
            id: rentalRate?.id ?? undefined,
            itemId,
            currencyCode: baseCurrencyCode,
            dayRate: rentalRate?.dayRate ?? undefined,
            weekRate: rentalRate?.weekRate ?? undefined,
            monthRate: rentalRate?.monthRate ?? undefined
          }}
        />
      ) : null}
      {isSerialTracked && baseCurrencyCode ? (
        <CustomerRentalRates itemId={itemId} rates={customerRentalRates} />
      ) : null}
      {customerParts ? (
        <CustomerParts customerParts={customerParts} itemId={itemId} />
      ) : null}
      <SalesRuleAssignmentsList
        itemId={itemId}
        assignments={salesRuleAssignments}
        library={salesRuleLibrary}
      />
      {/* The drawers of the customer part and rental rate child routes. */}
      <RecordOutlet />
    </VStack>
  );
}
