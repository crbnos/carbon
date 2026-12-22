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
import type { ToolSummary } from "~/modules/items/types";
import { ItemSalePriceForm } from "~/modules/items/ui/Item";
import { SalesRuleAssignmentsList } from "~/modules/sales/ui/SalesRules";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Parts.Tools.View
  );

  const { itemId } = params;
  if (!itemId) throw new Error("Could not find itemId");

  const [toolUnitSalePrice, salesRuleAssignments, salesRuleLibrary] =
    await Promise.all([
      api.items.getItemUnitSalePrice({ id: itemId }),
      getSalesRuleAssignmentsForItem(client, { itemId, companyId }),
      getSalesRulesList(client, companyId)
    ]);

  if (toolUnitSalePrice.error) {
    throw redirect(
      path.to.items,
      await flash(
        request,
        error(toolUnitSalePrice.error, "Failed to load tool unit sale price")
      )
    );
  }

  return {
    toolUnitSalePrice: toolUnitSalePrice.data,
    salesRuleAssignments: salesRuleAssignments.data ?? [],
    salesRuleLibrary: salesRuleLibrary.data ?? [],
    itemId
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Parts.Tools.Edit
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

  const updateToolUnitSalePrice = await upsertItemUnitSalePrice(client, {
    ...validation.data,
    companyId,
    itemId,
    updatedBy: userId,
    customFields: setCustomFields(formData)
  });
  if (updateToolUnitSalePrice.error) {
    throw redirect(
      path.to.tool(itemId),
      await flash(
        request,
        error(updateToolUnitSalePrice.error, "Failed to update tool sale price")
      )
    );
  }

  throw redirect(
    path.to.toolSales(itemId),
    await flash(request, success("Updated tool sale price"))
  );
}

export default function ToolSalesRoute() {
  const { toolUnitSalePrice, salesRuleAssignments, salesRuleLibrary, itemId } =
    useLoaderData<typeof loader>();
  const toolData = useRouteData<{ toolSummary: ToolSummary }>(
    path.to.tool(itemId)
  );
  const isSerialTracked = toolData?.toolSummary?.itemTrackingType === "Serial";

  const initialValues = {
    ...toolUnitSalePrice,
    laborWarrantyMonths: toolUnitSalePrice?.laborWarrantyMonths ?? undefined,
    partsWarrantyMonths: toolUnitSalePrice?.partsWarrantyMonths ?? undefined,
    salesUnitOfMeasureCode: toolUnitSalePrice?.salesUnitOfMeasureCode ?? "",
    ...getCustomFields(toolUnitSalePrice.customFields),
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
