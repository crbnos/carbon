// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { invoiceAutomationPosts } from "@carbon/utils/rental-invoice-plan";
import { getJobDatabaseClient } from "../../../db";
import {
  attachPostedInvoicePdf,
  emailPostedInvoice,
  postSalesInvoiceUnattended,
  resolveInvoiceAutomation,
  sendPostedInvoiceViaStripe
} from "../../../invoicing/automate-invoice";
import { inngest } from "../../client";

/**
 * Posts (and emails, or sends via Stripe) one drafted recurring invoice per
 * its source's invoice automation. Fired by Invoice / Sell to Customer for the
 * invoices they drafted; a person's Send is the sales-invoice-send job's. The
 * daily recurring-billing job runs the same steps inline. One run per contract
 * at a time for a contract's invoices, else per invoice: posting a contract
 * invoice checks the contract lines' revenue position, and two postings at once
 * refuse each other. Every step is idempotent.
 */
export const invoiceAutomateFunction = inngest.createFunction(
  {
    id: "invoice-automate",
    retries: 2,
    concurrency: {
      // Not has(): Inngest then gives every invoice without a contract one
      // shared key, and they all post in a single queue.
      key: "event.data.contractId != null ? event.data.contractId : event.data.invoiceId",
      limit: 1
    },
    triggers: { event: "carbon/invoice.automate" }
  },
  async ({ event, step, logger }) => {
    const { companyId, invoiceId } = event.data;
    const client = getCarbonServiceRole();

    const mode =
      event.data.mode ??
      (await step.run("resolve-mode", () =>
        resolveInvoiceAutomation(client, companyId, invoiceId)
      ));
    if (!invoiceAutomationPosts(mode)) return { mode, outcome: "skipped" };

    const posted = await step.run("post", () =>
      postSalesInvoiceUnattended({
        client,
        db: getJobDatabaseClient(),
        companyId,
        invoiceId
      })
    );
    // Every posted invoice gets its PDF, as a manual Post files one — also
    // under a mode that sends nothing.
    if (posted.outcome === "posted") {
      await step.run("pdf", () =>
        attachPostedInvoicePdf({ client, companyId, invoiceId })
      );
    }
    if (posted.outcome === "posted" && mode === "Post and Send via Stripe") {
      const sent = await step.run("stripe", () =>
        sendPostedInvoiceViaStripe({
          client,
          db: getJobDatabaseClient(),
          companyId,
          invoiceId
        })
      );
      return { mode, posted, sent };
    }
    if (posted.outcome !== "posted" || mode !== "Post and Email") {
      logger.info("Invoice automation finished", { invoiceId, ...posted });
      return { mode, posted };
    }

    const emailed = await step.run("email", () =>
      emailPostedInvoice({
        client,
        db: getJobDatabaseClient(),
        companyId,
        invoiceId
      })
    );
    return { mode, posted, emailed };
  }
);
