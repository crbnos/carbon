// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  faker,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { paymentValidator } from "~/modules/invoicing/invoicing.models";
import { journalOf } from "../journal.ts";

type PaymentInput = TestFormInput<typeof paymentValidator>;

/** Who, how much and from which account are filled in from the invoice it is
 *  started from. */
export const newPayment = form<PaymentInput>("payment");

/** The rest of it. */
export const paymentInput = (): PaymentInput => ({
  reference: unique("CHK").replace(" ", "-"),
  memo: faker.lorem.sentence()
});

/** A payment is started from its invoice (`salesInvoice.pay()`), not made on its own. */
export const payment = defineRecord({
  name: "payment",

  async create(): Promise<{ id: string }> {
    throw new Error("start a payment from its invoice: salesInvoice.pay()");
  },

  actions: (payment, { app, ui }) => ({
    async post() {
      await app.open(`/x/payments/${payment.id}`);
      await ui.action("payment.post").tap({ waitForSubmission: true });
    }
  }),

  questions: (payment, context) => ({
    header: () =>
      context.db
        .selectFrom("payment")
        .where("id", "=", payment.id)
        .where("companyId", "=", context.company.id)
        .select(["status", "paymentType", "totalAmount"])
        .executeTakeFirstOrThrow(),
    /** What the payment put in the general ledger: account number to amount. */
    journal: () => journalOf(payment.id, context)
  })
});
