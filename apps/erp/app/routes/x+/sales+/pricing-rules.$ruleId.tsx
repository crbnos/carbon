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
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { pricingRuleValidator } from "~/modules/sales/sales.models";
import {
  duplicatePricingRule,
  updatePricingRule
} from "~/modules/sales/sales.service";
import { toMatchedRule } from "~/modules/sales/sales.utils";
import PricingRuleForm from "~/modules/sales/ui/Pricing/PricingRuleForm";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Sales.PricingRules.View);

  const { ruleId } = params;
  if (!ruleId) throw notFound("ruleId not found");

  const pricingRule = await api.sales.getPricingRule({ id: ruleId });
  if (pricingRule.error) {
    throw redirect(
      path.to.salesPricingRules,
      await flash(
        request,
        error(pricingRule.error, "Failed to load pricing rule")
      )
    );
  }

  return { pricingRule: pricingRule.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Sales.PricingRules.Edit
  );

  const { ruleId } = params;
  if (!ruleId) throw notFound("ruleId not found");

  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "duplicate") {
    const result = await duplicatePricingRule(
      client,
      ruleId,
      companyId,
      userId
    );
    if (result.error) {
      throw redirect(
        `${path.to.salesPricingRules}?${getParams(request)}`,
        await flash(
          request,
          error(result.error, "Failed to duplicate pricing rule")
        )
      );
    }
    throw redirect(
      `${path.to.pricingRule(result.data!.id)}?${getParams(request)}`,
      await flash(request, success("Pricing rule duplicated"))
    );
  }

  const validation = await validator(pricingRuleValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const result = await updatePricingRule(
    client,
    ruleId,
    userId,
    validation.data
  );

  if (result.error) {
    throw redirect(
      `${path.to.salesPricingRules}?${getParams(request)}`,
      await flash(request, error(result.error, "Failed to update pricing rule"))
    );
  }

  throw redirect(
    `${path.to.salesPricingRules}?${getParams(request)}`,
    await flash(request, success("Pricing rule updated"))
  );
}

export default function EditPricingRuleRoute() {
  const { pricingRule } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();

  if (!pricingRule) return null;

  const initialValues = {
    id: pricingRule.id,
    name: pricingRule.name,
    ruleType: pricingRule.ruleType,
    amountType: pricingRule.amountType,
    amount: pricingRule.amount,
    minQuantity: pricingRule.minQuantity ?? undefined,
    maxQuantity: pricingRule.maxQuantity ?? undefined,
    customerIds: pricingRule.customerIds ?? [],
    customerTypeIds: pricingRule.customerTypeIds ?? [],
    itemIds: pricingRule.itemIds ?? [],
    itemId:
      pricingRule.ruleType === "Configuration"
        ? (pricingRule.itemIds?.[0] ?? undefined)
        : undefined,
    itemPostingGroupId: pricingRule.itemPostingGroupId ?? undefined,
    validFrom: pricingRule.validFrom ?? undefined,
    validTo: pricingRule.validTo ?? undefined,
    priority: pricingRule.priority ?? 0,
    active: pricingRule.active,
    configurationPrices: toMatchedRule(pricingRule).configurationPrices
  };

  return (
    <PricingRuleForm
      key={pricingRule.id}
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
