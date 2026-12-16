// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import { getPreferenceHeaders } from "@carbon/utils/headers";
import type { ActionFunctionArgs } from "react-router";
import { salesInvoiceSendValidator } from "~/modules/invoicing/invoicing.models";

/**
 * Sends a posted invoice: the Send dialog emails the contact, CC and BCC it
 * chose; Stripe's Send names no one.
 */
export async function action(args: ActionFunctionArgs) {
  const input = await validator(salesInvoiceSendValidator).request(args, {
    params: ["invoiceId"]
  });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  // The dialog's CC and BCC replace the defaults: none posted is none chosen.
  const chosen = input.data.via === "Email" ? [] : undefined;
  return api.invoicing.sendSalesInvoice({
    ...input.data,
    cc: input.data.cc ?? chosen,
    bcc: input.data.bcc ?? chosen,
    invoiceId: input.params.invoiceId,
    locale: getPreferenceHeaders(args.request).locale
  });
}
