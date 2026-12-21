// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";

const logger = getLogger("erp", "sales-return-order");

export async function loader({ request }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Sales.Returns.View);

  const url = new URL(request.url);
  const customerId = url.searchParams.get("customerId");
  const salesOrderId = url.searchParams.get("salesOrderId");
  const search = url.searchParams.get("search");
  const limitParam = Number(url.searchParams.get("limit"));
  const offsetParam = Number(url.searchParams.get("offset"));

  if (!customerId) {
    return { lines: [], totalCount: 0 };
  }

  const result = await api.sales.getReturnableLinesForCustomer({
    salesOrderId: salesOrderId ?? undefined,
    search: search ?? undefined,
    limit: Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 5,
    offset: Number.isFinite(offsetParam) && offsetParam > 0 ? offsetParam : 0,
    customerId
  });

  if (result.error) {
    logger.error("Failed to load returnable sales lines", {
      error: result.error
    });
    return { lines: [], totalCount: 0 };
  }

  const lines = result.data ?? [];
  return { lines, totalCount: lines[0]?.totalCount ?? 0 };
}
