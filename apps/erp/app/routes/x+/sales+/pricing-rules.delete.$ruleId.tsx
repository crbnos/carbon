// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import { deletePricingRule } from "~/modules/sales/sales.service";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Sales.PricingRules.View);

  const { ruleId } = params;
  if (!ruleId) throw notFound("ruleId not found");

  const pricingRule = await api.sales.getPricingRule({ id: ruleId });
  if (pricingRule.error) {
    throw redirect(
      `${path.to.salesPricingRules}?${getParams(request)}`,
      await flash(
        request,
        error(pricingRule.error, "Failed to get pricing rule")
      )
    );
  }

  return { pricingRule: pricingRule.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(
    request,
    Permissions.Sales.PricingRules.Full
  );

  const { ruleId } = params;
  if (!ruleId) {
    throw redirect(
      path.to.salesPricingRules,
      await flash(request, error(null, "Failed to get pricing rule id"))
    );
  }

  const { error: deleteError } = await deletePricingRule(client, ruleId);
  if (deleteError) {
    throw redirect(
      path.to.salesPricingRules,
      await flash(request, error(deleteError, "Failed to delete pricing rule"))
    );
  }

  throw redirect(
    path.to.salesPricingRules,
    await flash(request, success("Pricing rule deleted"))
  );
}

export default function DeletePricingRuleRoute() {
  const { ruleId } = useParams();
  const { pricingRule } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.salesPricingRules);

  const { t } = useLingui();

  if (!pricingRule) return null;
  if (!ruleId) throw notFound("ruleId not found");

  return (
    <ConfirmDelete
      action={path.to.deletePricingRule(ruleId)}
      name={pricingRule.name}
      text={t`Are you sure you want to delete the pricing rule: ${pricingRule.name}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
