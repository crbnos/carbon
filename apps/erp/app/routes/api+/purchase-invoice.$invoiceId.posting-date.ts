// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { LoaderFunctionArgs } from "react-router";

/**
 * The day this purchase invoice would post on for `?date=`, or what refuses
 * it, without posting: the post modal's Posting Date field reads it. With
 * `?ifDateRefused=today` a refused date answers today and the reason. The
 * post makes the same checks again, so this answer authorizes nothing.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request);
  const query = new URL(request.url).searchParams;
  return api.invoicing.checkPurchaseInvoicePostingDate({
    invoiceId: params.invoiceId ?? "",
    postingDate: query.get("date") ?? "",
    ...(query.get("ifDateRefused") === "today"
      ? { ifDateRefused: "today" as const }
      : {})
  });
}
