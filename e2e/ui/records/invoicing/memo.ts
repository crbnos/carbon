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
import type { memoValidator } from "~/modules/invoicing/invoicing.models";
import { expectJournal } from "../journal.ts";

const newMemo = form<TestFormInput<typeof memoValidator>>("memo");

/** A credit or debit with a customer, or with a supplier. */
export const memo = defineRecord({
  name: "memo",

  async create(
    { app, ui },
    {
      customer,
      supplier,
      ...input
    }: {
      customer?: { name: string };
      supplier?: { name: string };
      direction: "Credit" | "Debit";
      netAmount: number;
    }
  ) {
    await app.open(
      `/x/credits/new?party=${supplier ? "supplier" : "customer"}`
    );
    const entered = await ui.save(newMemo, {
      customerId: customer?.name,
      supplierId: supplier?.name,
      ...input,
      reference: unique("REF").replace(" ", "-"),
      notes: faker.lorem.sentence()
    });
    return { id: await ui.recordId("credits"), entered };
  },

  actions: (memo, context) => {
    const { app, ui } = context;
    const page = `/x/credits/${memo.id}`;
    return {
      async post() {
        await app.open(page);
        await ui.press("Post", { saves: true });
      },
      async void() {
        await app.open(page);
        await ui.press("More options");
        await ui.press("Void");
        await ui.press("Void", { saves: true });
      },
      assert: {
        async matchesEntered() {
          await app.open(page);
          await ui.form("memo").shows(memo.entered);
        },
        async hasStatus(status: string) {
          await app.open(page);
          await ui.status().sees(status);
        },
        /** What it put in the general ledger, by account number. */
        hasJournal: (accounts: Parameters<typeof expectJournal>[2]) =>
          expectJournal(context, page, accounts)
      }
    };
  }
});
