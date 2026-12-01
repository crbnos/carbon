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
import { expectJournal } from "../journal.ts";

type PaymentInput = TestFormInput<typeof paymentValidator>;

/** Who, how much and from which account are filled in from the invoice it is
 *  started from. */
export const newPayment = form<PaymentInput>("payment");

/** The rest of it. */
export const paymentInput = (): PaymentInput => ({
  reference: unique("CHK").replace(" ", "-"),
  memo: faker.lorem.sentence()
});

/** Started from its invoice: `salesInvoice.pay()`. */
export const payment = defineRecord({
  name: "payment",

  actions: (payment: { id: string; entered: PaymentInput }, context) => {
    const { app, ui } = context;
    return {
      async post() {
        await app.open(`/x/payments/${payment.id}`);
        await ui.action("payment.post").tap({ waitForSubmission: true });
      },
      /** What its pages must show. */
      assert: {
        async matchesEntered() {
          await app.open(`/x/payments/${payment.id}`);
          await ui.form("payment").shows(payment.entered);
        },
        /** What it put in the general ledger, by account number. */
        hasJournal: (accounts: Parameters<typeof expectJournal>[2]) =>
          expectJournal(context, `/x/payments/${payment.id}`, accounts),
        async hasStatus(status: string) {
          await app.open(`/x/payments/${payment.id}`);
          await ui.text("record.status").shows(status);
        }
      }
    };
  }
});
