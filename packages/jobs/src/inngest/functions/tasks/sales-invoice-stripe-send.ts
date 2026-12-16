// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { SALES_INVOICE_STRIPE_SEND_FAILED } from "@carbon/database/sales-invoice-send";
import { getJobDatabaseClient } from "../../../db";
import {
  failQueuedSend,
  sendPostedInvoiceViaStripe
} from "../../../invoicing/automate-invoice";
import { inngest } from "../../client";

/**
 * Sends a posted invoice through Stripe for a person's Send. Stamps sent only
 * after Stripe takes it; a zero invoice sends nothing and ends the queue.
 */
export const salesInvoiceStripeSendFunction = inngest.createFunction(
  {
    id: "sales-invoice-stripe-send",
    retries: 2,
    concurrency: { key: "event.data.invoiceId", limit: 1 },
    onFailure: ({ event }) =>
      failQueuedSend(
        getCarbonServiceRole(),
        event.data.event.data,
        SALES_INVOICE_STRIPE_SEND_FAILED
      ),
    triggers: { event: "carbon/sales-invoice.stripe-send" }
  },
  async ({ event, step }) => {
    const { companyId, invoiceId, queuedAt } = event.data;
    const sent = await step.run("stripe", () =>
      sendPostedInvoiceViaStripe({
        client: getCarbonServiceRole(),
        db: getJobDatabaseClient(),
        companyId,
        invoiceId,
        queuedAt
      })
    );
    return { sent };
  }
);
