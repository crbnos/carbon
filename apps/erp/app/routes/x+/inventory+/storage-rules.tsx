// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { RecordOutlet } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { isTransactionSurface } from "@carbon/utils/rules";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { z } from "zod";
import { usePlanGate } from "~/hooks/usePlanGate";
import { storageRuleSeverities } from "~/modules/inventory/inventory.models";
import StorageRulesGroups from "~/modules/inventory/ui/StorageRules/StorageRulesGroups";
import StorageRulesUpgradeOverlay from "~/modules/inventory/ui/StorageRules/StorageRulesUpgradeOverlay";
import type { Handle } from "~/utils/handle";
import { SINGLE_LOAD_LIMIT } from "~/utils/pagination";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Storage Rules`,
  to: path.to.storageRules
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Inventory.StorageRules.View
  );

  const rules = await api.shared.getEnforcementRules({
    search: null,
    limit: SINGLE_LOAD_LIMIT,
    offset: 0,
    sorts: [],
    family: "storage"
  });

  if (rules.error) {
    throw redirect(
      path.to.storageUnits,
      await flash(request, error(rules.error, "Failed to load storage rules"))
    );
  }

  const ids = (rules.data?.rows ?? []).map((r) => r.id);
  const counts = await api.shared.getEnforcementRuleAssignmentCounts({
    ruleIds: ids
  });

  const countsData = (counts.data ?? {}) as Record<string, number>;
  const rows = (rules.data?.rows ?? []).map((r) => ({
    ...r,
    severity: z.enum(storageRuleSeverities).parse(r.severity),
    surfaces: r.surfaces?.filter(isTransactionSurface),
    assignmentCount: countsData[r.id] ?? 0
  }));

  return { rows };
}

export default function StorageRulesRoute() {
  const { rows } = useLoaderData<typeof loader>();
  const { isGated } = usePlanGate({ feature: "STORAGE_RULES" });

  if (isGated) {
    return <StorageRulesUpgradeOverlay />;
  }

  return (
    <>
      <StorageRulesGroups rules={rows} />
      <RecordOutlet />
    </>
  );
}
