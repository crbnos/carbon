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
import { VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { useRouteData } from "~/hooks";
import { itemUnitSalePriceValidator } from "~/modules/items/items.models";
import { upsertItemUnitSalePrice } from "~/modules/items/items.service";
import type { ConsumableSummary } from "~/modules/items/types";
import { ItemSalePriceForm } from "~/modules/items/ui/Item";
import { SalesRuleAssignmentsList } from "~/modules/sales/ui/SalesRules";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Parts.Consumables.View
  );

  const { itemId } = params;
  if (!itemId) throw new Error("Could not find itemId");

  const [consumableUnitSalePrice, salesRuleAssignments, salesRuleLibrary] =
    await Promise.all([
      api.items.getItemUnitSalePrice({ id: itemId }),
      getSalesRuleAssignmentsForItem(client, { itemId, companyId }),
      getSalesRulesList(client, companyId)
    ]);

  if (consumableUnitSalePrice.error) {
    throw redirect(
      path.to.items,
      await flash(
        request,
        error(
          consumableUnitSalePrice.error,
          "Failed to load consumable unit sale price"
        )
      )
    );
  }

  return {
    consumableUnitSalePrice: consumableUnitSalePrice.data,
    salesRuleAssignments: salesRuleAssignments.data ?? [],
    salesRuleLibrary: salesRuleLibrary.data ?? [],
    itemId
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Parts.Consumables.Edit
  );

  const { itemId } = params;
  if (!itemId) throw new Error("Could not find itemId");

  const formData = await request.formData();
  const validation = await validator(itemUnitSalePriceValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const updateConsumableUnitSalePrice = await upsertItemUnitSalePrice(client, {
    ...validation.data,
    companyId,
    itemId,
    updatedBy: userId,
    customFields: setCustomFields(formData)
  });
  if (updateConsumableUnitSalePrice.error) {
    throw redirect(
      path.to.consumable(itemId),
      await flash(
        request,
        error(
          updateConsumableUnitSalePrice.error,
          "Failed to update consumable sale price"
        )
      )
    );
  }

  throw redirect(
    path.to.consumableSales(itemId),
    await flash(request, success("Updated consumable sale price"))
  );
}

export default function ConsumableSalesRoute() {
  const {
    consumableUnitSalePrice,
    salesRuleAssignments,
    salesRuleLibrary,
    itemId
  } = useLoaderData<typeof loader>();
  const consumableData = useRouteData<{ consumableSummary: ConsumableSummary }>(
    path.to.consumable(itemId)
  );
  const isSerialTracked =
    consumableData?.consumableSummary?.itemTrackingType === "Serial";

  const initialValues = {
    ...consumableUnitSalePrice,
    laborWarrantyMonths:
      consumableUnitSalePrice?.laborWarrantyMonths ?? undefined,
    partsWarrantyMonths:
      consumableUnitSalePrice?.partsWarrantyMonths ?? undefined,
    salesUnitOfMeasureCode:
      consumableUnitSalePrice?.salesUnitOfMeasureCode ?? "",
    ...getCustomFields(consumableUnitSalePrice.customFields),
    itemId: itemId
  };

  return (
    <VStack spacing={4} className="p-4">
      <ItemSalePriceForm
        key={initialValues.itemId}
        initialValues={initialValues}
        isSerialTracked={isSerialTracked}
      />
      <SalesRuleAssignmentsList
        itemId={itemId}
        assignments={salesRuleAssignments}
        library={salesRuleLibrary}
      />
    </VStack>
  );
}
