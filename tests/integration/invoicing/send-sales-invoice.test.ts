// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Sending a posted sales invoice again queues invoice automation to resend
// it. When the queue refuses, the person is told the send failed.

import type { Company } from "@tests/helpers/company";
import { postServiceInvoice } from "@tests/helpers/documents";
import {
  receivedEvents,
  refusingEvents
} from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import { sendSalesInvoice } from "~/modules/invoicing/invoicing.server";

const INVOICING = { invoicing: "all" } as const;

/** The resends queued for the invoice. */
const resendsOf = (company: Company, invoiceId: string) =>
  receivedEvents({ companyId: company.companyId, invoiceId }).filter(
    (event) => event.data.resend === true
  );

test("a posted invoice not yet sent is queued to send again", async ({
  as,
  company
}) => {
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

test("a send the queue refuses is refused", async ({ as, company }) => {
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
