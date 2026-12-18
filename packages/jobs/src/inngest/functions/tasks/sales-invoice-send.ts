// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import {
  SALES_INVOICE_SEND_FAILED,
  type SalesInvoiceSendVia
} from "@carbon/database/invoice-automation";
import { stampSalesInvoiceSendFailed } from "@carbon/database/sales-invoice-send";
import { getJobDatabaseClient } from "../../../db";
import {
  emailPostedInvoice,
  sendPostedInvoiceViaStripe
} from "../../../invoicing/automate-invoice";
import { inngest } from "../../client";

/**
 * Sends a posted invoice as a person asked: by email to the contact, CC and
 * BCC they chose, or through Stripe. Stamps sent only once the mail server or
 * Stripe takes it. A send that fails every retry ends its queue with why,
 * rather than read "Sending…" until it times out.
 */
export const salesInvoiceSendFunction = inngest.createFunction(
  {
    id: "sales-invoice-send",
    retries: 2,
    concurrency: { key: "event.data.invoiceId", limit: 1 },
    onFailure: async ({ event }) => {
      const { companyId, invoiceId, queuedAt, via } = event.data.event.data;
      await stampSalesInvoiceSendFailed(
        getCarbonServiceRole(),
        { companyId, invoiceId },
        {
          sendError: SALES_INVOICE_SEND_FAILED[via as SalesInvoiceSendVia],
          owner: { queuedAt }
        }
      );
    },
    triggers: { event: "carbon/sales-invoice.send" }
  },
  async ({ event, step }) => {
    const request = event.data;
    const { companyId, invoiceId, queuedAt } = request;
    const sent = await step.run("send", () => {
      const common = {
        client: getCarbonServiceRole(),
        db: getJobDatabaseClient(),
        companyId,
        invoiceId,
        queuedAt
      };
      return request.via === "Stripe"
        ? sendPostedInvoiceViaStripe(common)
        : emailPostedInvoice({
            ...common,
            recipient: {
              customerContactId: request.customerContactId,
              cc: request.cc,
              bcc: request.bcc
            },
            senderUserId: request.senderUserId
          });
    });
    return { sent };
  }
);
