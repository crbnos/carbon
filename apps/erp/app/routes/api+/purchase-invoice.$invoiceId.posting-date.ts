// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { LoaderFunctionArgs } from "react-router";

/**
 * What posting this purchase invoice on `?date=` would be refused for, without
 * posting: the post modal's Posting Date field reads it. The post makes the
 * same checks again, so this answer authorizes nothing.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request);
  return api.invoicing.checkPurchaseInvoicePostingDate({
    invoiceId: params.invoiceId ?? "",
    postingDate: new URL(request.url).searchParams.get("date") ?? ""
  });
}
