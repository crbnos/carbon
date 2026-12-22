// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { pricingRuleValidator } from "~/modules/sales/sales.models";
import { createPricingRule } from "~/modules/sales/sales.service";
import PricingRuleForm from "~/modules/sales/ui/Pricing/PricingRuleForm";
import { getParams, path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Sales.PricingRules.Create);
  return null;
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Sales.PricingRules.Create
  );

  const formData = await request.formData();
  const validation = await validator(pricingRuleValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const result = await createPricingRule(
    client,
    companyId,
    userId,
    validation.data
  );

  if (result.error) {
    throw redirect(
      `${path.to.salesPricingRules}?${getParams(request)}`,
      await flash(request, error(result.error, "Failed to create pricing rule"))
    );
  }

  throw redirect(
    `${path.to.salesPricingRules}?${getParams(request)}`,
    await flash(request, success("Pricing rule created"))
  );
}

export default function NewPricingRuleRoute() {
  const dialog = useRouteDialog();

  return (
    <PricingRuleForm
      initialValues={{
        name: "",
        ruleType: "Discount",
        amountType: "Percentage",
        amount: 0,
        priority: 0,
        active: true,
        customerIds: [],
        customerTypeIds: [],
        itemIds: []
      }}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
