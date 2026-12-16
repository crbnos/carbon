// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import { getPreferenceHeaders } from "@carbon/utils/headers";
import type { ActionFunctionArgs } from "react-router";
import { salesInvoicePostValidator } from "~/modules/invoicing/invoicing.models";

export async function action(args: ActionFunctionArgs) {
  const input = await validator(salesInvoicePostValidator).request(args, {
    params: ["invoiceId"]
  });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.invoicing.postSalesInvoice({
    ...input.data,
    // The dialog always shows CC and BCC: none submitted is a list the person
    // cleared.
    cc: input.data.cc ?? [],
    bcc: input.data.bcc ?? [],
    invoiceId: input.params.invoiceId,
    acknowledged: input.formData?.get("acknowledged") === "true",
    locale: getPreferenceHeaders(args.request).locale
  });
  if (result.error?.category === "conflict") {
    // Each refused confirmation starts a fresh preview, even when the
    // selected date is unchanged or an earlier request is still in flight.
    return {
      ...result,
      refreshDatePreview: {
        postingDate: input.data.postingDate,
        key: crypto.randomUUID()
      }
    };
  }
  // The violation modal reads `violations` off the response.
  if (result.data && "violations" in result.data) return result.data;
  return result;
}
