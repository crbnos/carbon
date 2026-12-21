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
import type { MaterialSummary } from "~/modules/items/types";
import { ItemSalePriceForm } from "~/modules/items/ui/Item";
import { SalesRuleAssignmentsList } from "~/modules/sales/ui/SalesRules";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Parts.Materials.View
  );

  const { itemId } = params;
  if (!itemId) throw new Error("Could not find itemId");

  const [materialUnitSalePrice, salesRuleAssignments, salesRuleLibrary] =
    await Promise.all([
      api.items.getItemUnitSalePrice({ id: itemId }),
      getSalesRuleAssignmentsForItem(client, { itemId, companyId }),
      getSalesRulesList(client, companyId)
    ]);

  if (materialUnitSalePrice.error) {
    throw redirect(
      path.to.items,
      await flash(
        request,
        error(
          materialUnitSalePrice.error,
          "Failed to load material unit sale price"
        )
      )
    );
  }

  return {
    materialUnitSalePrice: materialUnitSalePrice.data,
    salesRuleAssignments: salesRuleAssignments.data ?? [],
    salesRuleLibrary: salesRuleLibrary.data ?? [],
    itemId
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Parts.Materials.Edit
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

  const updateMaterialUnitSalePrice = await upsertItemUnitSalePrice(client, {
    ...validation.data,
    companyId,
    itemId,
    updatedBy: userId,
    customFields: setCustomFields(formData)
  });
  if (updateMaterialUnitSalePrice.error) {
    throw redirect(
      path.to.material(itemId),
      await flash(
        request,
        error(
          updateMaterialUnitSalePrice.error,
          "Failed to update material sale price"
        )
      )
    );
  }

  throw redirect(
    path.to.materialSales(itemId),
    await flash(request, success("Updated material sale price"))
  );
}

export default function MaterialSalesRoute() {
  const {
    materialUnitSalePrice,
    salesRuleAssignments,
    salesRuleLibrary,
    itemId
  } = useLoaderData<typeof loader>();
  const materialData = useRouteData<{ materialSummary: MaterialSummary }>(
    path.to.material(itemId)
  );
  const isSerialTracked =
    materialData?.materialSummary?.itemTrackingType === "Serial";

  const initialValues = {
    ...materialUnitSalePrice,
    laborWarrantyMonths:
      materialUnitSalePrice?.laborWarrantyMonths ?? undefined,
    partsWarrantyMonths:
      materialUnitSalePrice?.partsWarrantyMonths ?? undefined,
    salesUnitOfMeasureCode: materialUnitSalePrice?.salesUnitOfMeasureCode ?? "",
    ...getCustomFields(materialUnitSalePrice.customFields),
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
