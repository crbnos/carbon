// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { RecordOutlet } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { isSalesRuleSurface } from "@carbon/utils/rules";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { z } from "zod";
import { usePlanGate } from "~/hooks/usePlanGate";
import { salesRuleSeverities } from "~/modules/sales/sales.models";
import {
  SalesRulesGroups,
  SalesRulesUpgradeOverlay
} from "~/modules/sales/ui/SalesRules";
import type { Handle } from "~/utils/handle";
import { SINGLE_LOAD_LIMIT } from "~/utils/pagination";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Sales Rules`,
  to: path.to.salesRules
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Sales.SalesRules.View);

  const rules = await api.shared.getEnforcementRules({
    search: null,
    limit: SINGLE_LOAD_LIMIT,
    offset: 0,
    sorts: [],
    family: "sales"
  });

  if (rules.error) {
    throw redirect(
      path.to.salesOrders,
      await flash(request, error(rules.error, "Failed to load sales rules"))
    );
  }

  const ids = (rules.data?.rows ?? []).map((r) => r.id);
  const counts = await api.shared.getEnforcementRuleAssignmentCounts({
    ruleIds: ids
  });

  const countsData = (counts.data ?? {}) as Record<string, number>;
  const rows = (rules.data?.rows ?? []).map((r) => ({
    ...r,
    severity: z.enum(salesRuleSeverities).parse(r.severity),
    surfaces: r.surfaces?.filter(isSalesRuleSurface),
    assignmentCount: countsData[r.id] ?? 0
  }));

  return { rows };
}

export default function SalesRulesRoute() {
  const { rows } = useLoaderData<typeof loader>();
  const { isGated } = usePlanGate({ feature: "SALES_RULES" });

  if (isGated) {
    return <SalesRulesUpgradeOverlay />;
  }

  return (
    <>
      <SalesRulesGroups rules={rows} />
      <RecordOutlet />
    </>
  );
}
