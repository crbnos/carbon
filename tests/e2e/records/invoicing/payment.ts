// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  expect,
  faker,
  form,
  TestRecord,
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
export class Payment extends TestRecord<{
  id: string;
  entered: PaymentInput;
  /** The invoice it was started from, as its page names it. */
  invoice: string;
}> {
  static readonly recordName = "payment";

  private get page() {
    return `/x/payments/${this.made.id}`;
  }

  async post() {
    await this.app.goto(`/x/payments/${this.made.id}`);
    await this.ui.action("payment.post").tap({ waitForSubmission: true });
  }

  /** Settles its invoice with these amounts, in place of what it was
   *  started with, and saves them. */
  async settle(amounts: {
    applied: number;
    discount?: number;
    writeOff?: number;
  }) {
    const { ui } = this;
    const { invoice } = this.made;
    await this.app.goto(this.page);
    const grid = ui.in("grid");
    await grid.enter(invoice, "Applied", amounts.applied);
    await grid.enter(invoice, "Discount", amounts.discount ?? 0);
    await grid.enter(invoice, "Write-off", amounts.writeOff ?? 0);
    await ui.press("Save applications", { saves: true });
  }

  /** Voids it: what it paid is owed again. */
  async void() {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.press("More options");
    await ui.press("Void");
    await ui.press("Void", { saves: true });
  }

  /** Opens the void dialog and leaves it by Cancel. */
  async startToVoid() {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.press("More options");
    await ui.press("Void");
    await ui.press("Cancel");
  }

  /** What its pages must show. */
  readonly assert = {
    matchesEntered: async () => {
      await this.app.goto(`/x/payments/${this.made.id}`);
      await this.ui.form("payment").shows(this.made.entered);
    },
    /** The cash it pays. */
    hasTotal: async (totalAmount: number) => {
      await this.app.goto(this.page);
      await this.ui.form("payment").shows({ totalAmount });
    },
    /** Its invoice's line cannot be saved with these amounts: together
     *  they settle more than the invoice owes. */
    cannotSettle: async (amounts: { applied: number; discount: number }) => {
      const { ui } = this;
      const { invoice } = this.made;
      await this.app.goto(this.page);
      const grid = ui.in("grid");
      // A discount on a line that settles its invoice takes the applied
      // amount down with it: the applied amount is typed after it.
      await grid.enter(invoice, "Discount", amounts.discount);
      await grid.enter(invoice, "Applied", amounts.applied);
      await ui.sees("A line settles more than its invoice's open balance");
      await expect(ui.named("Save applications")).toBeDisabled();
    },
    /** What it put in the general ledger, by account number. */
    hasJournal: async (accounts: Parameters<typeof expectLines>[1]) => {
      await this.app.goto(this.page);
      // Its own entry, which its page lists beside what it settles: the
      // page's first heading can be an invoice it settles.
      await this.ui.named("JE-").click();
      await expectLines(this.context, accounts);
    },
    hasStatus: async (status: string) => {
      await this.app.goto(`/x/payments/${this.made.id}`);
      await this.ui.status().sees(status);
    }
  };
}
