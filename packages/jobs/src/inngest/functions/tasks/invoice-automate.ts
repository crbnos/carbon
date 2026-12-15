// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { markSalesInvoiceSendFailed } from "@carbon/database/sales-invoice-send";
import { getJobDatabaseClient } from "../../../db";
import { automateInvoice } from "../../../invoicing/automate-invoice";
import { inngest } from "../../client";

/**
 * Posts (and emails, or sends via Stripe) one drafted recurring invoice per
 * its source's invoice automation. Fired by Invoice / Sell to Customer for the invoices they
 * drafted, and by the invoice's Send of a posted invoice that goes through
 * Stripe (with `mode` and `queuedAt`; a Send by email is the
 * sales-invoice-email job's). The daily recurring-billing job runs the same
 * steps inline. One run per invoice at a time; every step is idempotent.
 */
export const invoiceAutomateFunction = inngest.createFunction(
  {
    id: "invoice-automate",
    retries: 2,
    concurrency: { key: "event.data.invoiceId", limit: 1 },
    onFailure: async ({ event, logger }) => {
      const { companyId, invoiceId, queuedAt } = event.data.event.data;
      // A person's Send failed on every retry: say so now, rather than read
      // "Sending…" until it times out. Only its own queue: a newer Send's stays.
      if (!queuedAt) return;
      const error = await markSalesInvoiceSendFailed(
        getCarbonServiceRole(),
        { companyId, invoiceId },
        { sendError: "Failed to send invoice", queuedAt }
      );
      if (error) {
        logger.error("Failed to record a failed invoice send", {
          companyId,
          invoiceId,
          error
        });
      }
    },
    triggers: { event: "carbon/invoice.automate" }
  },
  async ({ event, step }) => {
    const { companyId, invoiceId, mode, locale, senderUserId, queuedAt } =
      event.data;
    return automateInvoice(
      {
        client: getCarbonServiceRole(),
        db: getJobDatabaseClient(),
        companyId,
        invoiceId,
        mode,
        locale,
        senderUserId,
        queuedAt
      },
      step
    );
  }
);
