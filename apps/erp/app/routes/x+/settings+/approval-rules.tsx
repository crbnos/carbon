// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { getApprovalRules } from "@carbon/ee/approvals.server";
import { RecordOutlet } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { usePlanGate } from "~/hooks/usePlanGate";
import {
  ApprovalRules,
  ApprovalRulesUpgradeOverlay
} from "~/modules/settings/ui";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Approval Rules`,
  to: path.to.approvalRules
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Settings.ApprovalRules.View
  );

  const serviceRole = getCarbonServiceRole();

  const [rules, groupsResult] = await Promise.all([
    getApprovalRules(serviceRole, companyId),
    client
      .from("group")
      .select("id, name")
      .eq("companyId", companyId)
      .eq("isCustomerOrgGroup", false)
      .eq("isCustomerTypeGroup", false)
      .eq("isSupplierOrgGroup", false)
      .eq("isSupplierTypeGroup", false)
  ]);

  if (rules.error) {
    throw redirect(
      path.to.settings,
      await flash(request, error(rules.error, "Failed to load approval rules"))
    );
  }

  const groupMap = new Map(
    (groupsResult.data || []).map((g) => [g.id, g.name])
  );

  const enrichedRules = (rules.data || []).map((rule) => ({
    ...rule,
    approverGroupNames: rule.approverGroupIds
      ? rule.approverGroupIds
          .map((id) => groupMap.get(id))
          .filter((name): name is string => !!name)
      : []
  }));

  const poRules = enrichedRules
    .filter((r) => r.documentType === "purchaseOrder")
    .sort((a, b) => (a.lowerBoundAmount ?? 0) - (b.lowerBoundAmount ?? 0));

  const qdRules = enrichedRules.filter(
    (r) => r.documentType === "qualityDocument"
  );

  const supplierRules = enrichedRules.filter(
    (r) => r.documentType === "supplier"
  );

  const changeOrderRules = enrichedRules.filter(
    (r) => r.documentType === "changeOrder"
  );

  const changeRequestRules = enrichedRules.filter(
    (r) => r.documentType === "projectChangeRequest"
  );
  const scrapRules = enrichedRules
    .filter((r) => r.documentType === "scrap")
    .sort((a, b) => (a.lowerBoundAmount ?? 0) - (b.lowerBoundAmount ?? 0));

  const methodRules = enrichedRules.filter(
    (r) => r.documentType === "methodChangeRequest"
  );
  // A rule names its item by id; the card shows the item's readable id.
  const itemIds = methodRules.flatMap((r) => (r.itemId ? [r.itemId] : []));
  const items =
    itemIds.length > 0
      ? await client
          .from("item")
          .select("id, readableIdWithRevision")
          .in("id", itemIds)
          .eq("companyId", companyId)
      : { data: [], error: null };
  if (items.error) {
    throw redirect(
      path.to.settings,
      await flash(request, error(items.error, "Failed to load approval rules"))
    );
  }
  const itemLabels = new Map(
    items.data.map((i) => [i.id, i.readableIdWithRevision])
  );
  const methodChangeRules = methodRules
    .map((rule) => ({
      ...rule,
      itemReadableId: rule.itemId ? (itemLabels.get(rule.itemId) ?? null) : null
    }))
    // The fallback rule first, then items in readable id order.
    .sort((a, b) =>
      (a.itemReadableId ?? "").localeCompare(b.itemReadableId ?? "")
    );

  return {
    poRules,
    qdRules,
    supplierRules,
    changeOrderRules,
    changeRequestRules,
    methodChangeRules,
    scrapRules
  };
}

export default function ApprovalSettingsRoute() {
  const {
    poRules,
    qdRules,
    supplierRules,
    changeOrderRules,
    changeRequestRules,
    methodChangeRules,
    scrapRules
  } = useLoaderData<typeof loader>();
  const { isGated } = usePlanGate({ feature: "APPROVAL_RULES" });

  if (isGated) {
    return <ApprovalRulesUpgradeOverlay />;
  }

  return (
    <>
      <ApprovalRules
        poRules={poRules}
        qdRules={qdRules}
        supplierRules={supplierRules}
        changeOrderRules={changeOrderRules}
        changeRequestRules={changeRequestRules}
        methodChangeRules={methodChangeRules}
        scrapRules={scrapRules}
      />
      <RecordOutlet />
    </>
  );
}
