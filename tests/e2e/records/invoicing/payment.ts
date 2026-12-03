// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  expect,
  faker,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { paymentValidator } from "~/modules/invoicing/invoicing.models";
import { expectLines } from "../journal.ts";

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

  actions: (
    payment: {
      id: string;
      entered: PaymentInput;
      /** The invoice it was started from, as its page names it. */
      invoice: string;
    },
    context
  ) => {
    const { app, ui } = context;
    const page = `/x/payments/${payment.id}`;
    return {
      async post() {
        await app.goto(`/x/payments/${payment.id}`);
        await ui.action("payment.post").tap({ waitForSubmission: true });
      },
      /** Settles its invoice with these amounts, in place of what it was
       *  started with, and saves them. */
      async settle(amounts: {
        applied: number;
        discount?: number;
        writeOff?: number;
      }) {
        await app.goto(page);
        const grid = ui.in("grid");
        await grid.enter(payment.invoice, "Applied", amounts.applied);
        await grid.enter(payment.invoice, "Discount", amounts.discount ?? 0);
        await grid.enter(payment.invoice, "Write-off", amounts.writeOff ?? 0);
        await ui.press("Save applications", { saves: true });
      },
      /** Voids it: what it paid is owed again. */
      async void() {
        await app.goto(page);
        await ui.press("More options");
        await ui.press("Void");
        await ui.press("Void", { saves: true });
      },
      /** Opens the void dialog and leaves it by Cancel. */
      async startToVoid() {
        await app.goto(page);
        await ui.press("More options");
        await ui.press("Void");
        await ui.press("Cancel");
      },
      /** What its pages must show. */
      assert: {
        async matchesEntered() {
          await app.goto(`/x/payments/${payment.id}`);
          await ui.form("payment").shows(payment.entered);
        },
        /** The cash it pays. */
        async hasTotal(totalAmount: number) {
          await app.goto(page);
          await ui.form("payment").shows({ totalAmount });
        },
        /** Its invoice's line cannot be saved with these amounts: together
         *  they settle more than the invoice owes. */
        async cannotSettle(amounts: { applied: number; discount: number }) {
          await app.goto(page);
          const grid = ui.in("grid");
          // A discount on a line that settles its invoice takes the applied
          // amount down with it: the applied amount is typed after it.
          await grid.enter(payment.invoice, "Discount", amounts.discount);
          await grid.enter(payment.invoice, "Applied", amounts.applied);
          await ui.sees("A line settles more than its invoice's open balance");
          await expect(ui.named("Save applications")).toBeDisabled();
        },
        /** What it put in the general ledger, by account number. */
        async hasJournal(accounts: Parameters<typeof expectLines>[1]) {
          await app.goto(page);
          // Its own entry, which its page lists beside what it settles: the
          // page's first heading can be an invoice it settles.
          await ui.named("JE-").click();
          await expectLines(context, accounts);
        },
        async hasStatus(status: string) {
          await app.goto(`/x/payments/${payment.id}`);
          await ui.status().sees(status);
        }
      }
    };
  }
});
