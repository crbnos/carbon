// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Sending a posted sales invoice again queues invoice automation to resend
// it. When the queue refuses, or the invoice could not go out, the person is
// told.

import { type Company, seedBatch } from "@tests/helpers/company";
import { postServiceInvoice } from "@tests/helpers/documents";
import {
  receivedEvents,
  refusingEvents
} from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import { sendSalesInvoice } from "~/modules/invoicing/invoicing.server";

const INVOICING = { invoicing: "all" } as const;

/** An active Email integration, so the company can email documents. */
const withEmail = (company: Company) =>
  seedBatch(company, (trx) =>
    trx
      .insertInto("companyIntegration")
      .values({
        id: "email",
        companyId: company.companyId,
        active: true,
        metadata: JSON.stringify({
          provider: "resend",
          fromEmail: "billing@example.com"
        })
      })
      .execute()
  );

/** The resends queued for the invoice. */
const resendsOf = (company: Company, invoiceId: string) =>
  receivedEvents({ companyId: company.companyId, invoiceId }).filter(
    (event) => event.data.resend === true
  );

test("a posted invoice not yet sent is queued to send again", async ({
  as,
  company
}) => {
  await withEmail(company);
  const invoiceId = await postServiceInvoice(company);

  const result = await sendSalesInvoice(as.employee(INVOICING), { invoiceId });

  expect(result).toBeOk({ invoiceId });
  expect(resendsOf(company, invoiceId)).toEqual([
    {
      name: "carbon/invoice.automate",
      data: { companyId: company.companyId, invoiceId, resend: true }
    }
  ]);
});

// Without Email the job would send nothing, and Send would read as done.
test("an invoice is not sent again by a company with no Email set up", async ({
  as,
  company
}) => {
  const invoiceId = await postServiceInvoice(company);

  const result = await sendSalesInvoice(as.employee(INVOICING), { invoiceId });

  expect(result).toBeRefused({
    category: "rule",
    message:
      "Email isn't set up for this company, so this can't be emailed. Send it without email, or set up Email in Settings → Integrations."
  });
  expect(resendsOf(company, invoiceId)).toEqual([]);
});

test("a send the queue refuses is refused", async ({ as, company }) => {
  await withEmail(company);
  const invoiceId = await postServiceInvoice(company);

  const result = await refusingEvents({ companyId: company.companyId }, () =>
    sendSalesInvoice(as.employee(INVOICING), { invoiceId })
  );

  expect(result).toBeRefused({
    category: "internal",
    message: "Failed to send invoice"
  });
  expect(resendsOf(company, invoiceId)).toEqual([]);
});
