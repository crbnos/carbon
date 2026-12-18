// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  faker,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { memoValidator } from "~/modules/invoicing/invoicing.models";
import { expectJournal } from "../journal.ts";

const newMemo = form<TestFormInput<typeof memoValidator>>("memo");

async function create(
  { app, ui }: RecordContext,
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
  await app.goto(`/x/credits/new?party=${supplier ? "supplier" : "customer"}`);
  const entered = await ui.save(newMemo, {
    customerId: customer?.name,
    supplierId: supplier?.name,
    ...input,
    reference: unique("REF").replace(" ", "-"),
    notes: faker.lorem.sentence()
  });
  return { id: await ui.recordId("credits"), entered };
}

/** A credit or debit with a customer, or with a supplier. */
export class Memo extends TestRecord<Made<typeof create>> {
  static readonly recordName = "memo";
  static readonly create = create;

  private get page() {
    return `/x/credits/${this.made.id}`;
  }

  async post() {
    await this.app.goto(this.page);
    await this.ui.press("Post", { saves: true });
  }

  async void() {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.press("More options");
    await ui.press("Void");
    await ui.press("Void", { saves: true });
  }

  readonly assert = {
    matchesEntered: async () => {
      await this.app.goto(this.page);
      await this.ui.form("memo").shows(this.made.entered);
    },
    hasStatus: async (status: string) => {
      await this.app.goto(this.page);
      await this.ui.status().sees(status);
    },
    /** What it put in the general ledger, by account number. */
    hasJournal: (accounts: Parameters<typeof expectJournal>[2]) =>
      expectJournal(this.context, this.page, accounts)
  };
}
