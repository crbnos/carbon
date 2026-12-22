// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { getScrapApprovals } from "@carbon/ee/approvals/scrap.server";
import { VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { usePlanGate } from "~/hooks/usePlanGate";
import ScrapApprovalsTable from "~/modules/production/ui/ScrapApprovals/ScrapApprovalsTable.ee";
import { ApprovalRulesUpgradeOverlay } from "~/modules/settings/ui";
import type { Handle } from "~/utils/handle";
import { SINGLE_LOAD_LIMIT } from "~/utils/pagination";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Scrap Approvals`,
  to: path.to.scrapApprovals
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { companyId } = await authorize(
    request,
    Permissions.Production.Jobs.View
  );

  // The decision lives on `approvalRequest`, which has no API-role policy,
  // so the list reads with the service role, scoped to the company. A
  // single load: the list has no registry entry to page by cursor.
  const approvals = await getScrapApprovals(getCarbonServiceRole(), companyId, {
    limit: SINGLE_LOAD_LIMIT,
    offset: 0
  });

  if (approvals.error) {
    throw redirect(
      path.to.production,
      await flash(
        request,
        error(approvals.error, "Failed to load scrap approvals")
      )
    );
  }

  const rows = approvals.data ?? [];
  return {
    approvals: rows,
    count: approvals.count ?? 0,
    isTruncated: rows.length >= SINGLE_LOAD_LIMIT
  };
}

export default function ScrapApprovalsRoute() {
  const { approvals, count, isTruncated } = useLoaderData<typeof loader>();
  const { isGated } = usePlanGate({ feature: "APPROVAL_RULES" });

  if (isGated) {
    return <ApprovalRulesUpgradeOverlay />;
  }

  return (
    <VStack spacing={0} className="h-full">
      <ScrapApprovalsTable
        data={approvals}
        count={count}
        isTruncated={isTruncated}
      />
    </VStack>
  );
}
