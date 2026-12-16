// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import { getPreferenceHeaders } from "@carbon/utils/headers";
import type { ActionFunctionArgs } from "react-router";
import { salesInvoiceSendValidator } from "~/modules/invoicing/invoicing.models";

/**
 * Sends a posted invoice to the contact and CC chosen in the Send dialog, by
 * email. With no contact it goes the way the invoice is sent (Stripe's Send,
 * which opens no dialog).
 */
export async function action(args: ActionFunctionArgs) {
  const input = await validator(
    salesInvoiceSendValidator.partial({ customerContact: true })
  ).request(args, { params: ["invoiceId"] });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  return api.invoicing.sendSalesInvoice({
    invoiceId: input.params.invoiceId,
    ...(input.data.customerContact
      ? {
          // The Send dialog is the email channel, whatever the invoice's own.
          via: "Email" as const,
          customerContact: input.data.customerContact,
          // The dialog always shows CC: none submitted is a list the person cleared.
          cc: input.data.cc ?? [],
          bcc: input.data.bcc ?? []
        }
      : {}),
    locale: getPreferenceHeaders(args.request).locale
  });
}
