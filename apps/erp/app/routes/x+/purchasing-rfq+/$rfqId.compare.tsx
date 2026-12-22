// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { Permissions } from "@carbon/database/access";
import type { LoaderFunctionArgs } from "react-router";
import { getSupplierQuotesForComparison } from "~/modules/purchasing/purchasing.service";
import { requireCompanyRecord } from "~/modules/shared/shared.service";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { companyId } = await authorize(
    request,
    Permissions.Purchasing.Rfqs.View
  );

  const { rfqId } = params;
  if (!rfqId) throw new Error("rfqId not found");

  const serviceRole = getCarbonServiceRole();

  // The comparison reads through the service role keyed on the URL's rfqId,
  // so the RFQ must belong to this company first.
  await requireCompanyRecord(serviceRole, "purchasingRfq", companyId, {
    id: rfqId
  });

  const comparison = await getSupplierQuotesForComparison(serviceRole, rfqId);

  return {
    quotes: comparison.data?.quotes ?? [],
    lines: comparison.data?.lines ?? [],
    prices: comparison.data?.prices ?? []
  };
}
