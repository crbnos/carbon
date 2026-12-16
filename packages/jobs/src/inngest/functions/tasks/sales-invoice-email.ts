// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { markSalesInvoiceSendFailed } from "@carbon/database/sales-invoice-send";
import { getJobDatabaseClient } from "../../../db";
import { emailPostedInvoice } from "../../../invoicing/automate-invoice";
import { inngest } from "../../client";

/**
 * Emails a posted invoice to the contact and CC a person chose (Post with
 * Email, or the invoice's Send). Stamps sent only after the mail server
 * accepts. It files the PDF only when none is filed.
 */
export const salesInvoiceEmailFunction = inngest.createFunction(
  {
    id: "sales-invoice-email",
    retries: 2,
    concurrency: { key: "event.data.invoiceId", limit: 1 },
    onFailure: async ({ event, logger }) => {
      const { companyId, invoiceId, queuedAt } = event.data.event.data;
      // Every retry failed before a stamp: say so, or it reads "Sending…"
      // forever. Only for this send's queue: a later Send owns a newer one.
      const error = await markSalesInvoiceSendFailed(
        getCarbonServiceRole(),
        { companyId, invoiceId },
        { sendError: "Failed to send email", queuedAt }
      );
      if (error) {
        logger.error("Failed to record a failed invoice email", {
          companyId,
          invoiceId,
          error
        });
      }
    },
    triggers: { event: "carbon/sales-invoice.email" }
  },
  async ({ event, step }) => {
    const {
      companyId,
      invoiceId,
      customerContactId,
      cc,
      bcc,
      locale,
      senderUserId,
      queuedAt
    } = event.data;
    const emailed = await step.run("email", () =>
      emailPostedInvoice({
        client: getCarbonServiceRole(),
        db: getJobDatabaseClient(),
        companyId,
        invoiceId,
        recipient: { customerContactId, cc, bcc },
        locale,
        senderUserId,
        queuedAt
      })
    );
    return { emailed };
  }
);
