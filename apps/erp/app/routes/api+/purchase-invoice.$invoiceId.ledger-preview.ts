// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { LoaderFunctionArgs } from "react-router";

/** The Post to GL dialog's preview of the journal, for the date and offset
 *  account asked. A refusal comes back as the result's error, for the dialog
 *  to show. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { invoiceId } = params;
  if (!invoiceId) throw new Response("Not found", { status: 404 });
  const search = new URL(request.url).searchParams;
  const { api } = await authorize(request);
  const { data, error } =
    await api.invoicing.previewPurchaseInvoiceLedgerPosting({
      invoiceId,
      postingDate: search.get("postingDate") ?? "",
      openingOffsetAccountId: search.get("openingOffsetAccountId") || undefined
    });
  return Response.json({
    data,
    error: error ? { message: error.message } : null
  });
}
