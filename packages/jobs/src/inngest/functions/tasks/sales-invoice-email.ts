// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { getJobDatabaseClient } from "../../../db";
import { emailPostedInvoice } from "../../../invoicing/automate-invoice";
import { inngest } from "../../client";

/**
 * Emails a posted invoice to the contact and CC a person chose (Post with
 * Email, or the invoice's Send). Stamps sent only after the mail server
 * accepts. The post already filed the PDF, so this files none.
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
      let update = getCarbonServiceRole()
        .from("salesInvoice")
        .update({ sendError: "Failed to send email", sendQueuedAt: null })
        .eq("id", invoiceId)
        .eq("companyId", companyId)
        .is("sentAt", null);
      if (queuedAt) update = update.eq("sendQueuedAt", queuedAt);
      const { error } = await update;
      if (error) {
        logger.error("Failed to record a failed invoice email", {
          companyId,
          invoiceId,
          error
        });
      }
    }
  },
  { event: "carbon/sales-invoice.email" },
  async ({ event, step }) => {
    const {
      companyId,
      invoiceId,
      customerContactId,
      cc,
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
        recipient: { customerContactId, cc },
        file: false,
        locale,
        senderUserId,
        queuedAt
      })
    );
    return { emailed };
  }
);
