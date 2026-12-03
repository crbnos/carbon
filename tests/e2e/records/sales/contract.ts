// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  bindRecord,
  defineRecord,
  faker,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { customerContractValidator } from "~/modules/sales/sales.models";
import { salesInvoice } from "../invoicing/sales-invoice.ts";
import { monthOf, usd } from "../made-up.ts";

const details =
  form<TestFormInput<typeof customerContractValidator>>("contract");

export const contract = defineRecord({
  name: "contract",

  /** The setup's first step; the contract is a draft until it is confirmed. */
  async create({ app, ui }, { customer }: { customer: { name: string } }) {
    await app.goto("/x/contract/new");
    const entered = await ui.save(details, {
      customerId: customer.name,
      name: unique(faker.company.catchPhrase()),
      customerReference: unique("PO").replace(" ", "-"),
      salesPersonId: any,
      notes: faker.lorem.sentence()
    });
    return { id: await ui.recordId("contract"), entered };
  },

  actions: (contract, context) => {
    const { app, ui } = context;
    const setup = `/x/contract/${contract.id}/setup`;
    return {
      /** Adds a service, at `rate` a month. */
      async addService(input: { service: string; rate: number }) {
        await app.goto(`${setup}/products`);
        await ui.press("Add Services");
        await ui.choose("Services", input.service);
        await ui.press("Add", { saves: true });
        await ui.enter(input.service, "Rate", input.rate);
        // The year a contract lasts, once the cell is saved.
        await ui.in("status").sees(usd(input.rate * 12));
      },

      /** Goes through the rest of the setup, and starts the contract. */
      async confirm() {
        await app.goto(`${setup}/products`);
        await ui.press("Next");
        // Its invoices are posted by hand, not by the jobs server.
        await ui.press("Advanced");
        await ui.choose("Invoicing", "Draft only");
        await ui.press("Next");
        await ui.press("Next");
        await ui.sees(
          "Every line is fully invoiced and recognizes what it bills."
        );
        await ui.press("Confirm");
        await ui.press("Confirm", { saves: true });
      },

      /** Drafts an invoice of what is due, and opens it. */
      async invoice() {
        await app.goto(`/x/contract/${contract.id}/details`);
        await ui.press("Invoice");
        await ui.press("Invoice", { saves: true });
        await app.goto(`/x/contract/${contract.id}/details`);
        await ui.named(/^AR\d/).click();
        const id = await ui.recordId("sales-invoice");
        return bindRecord(salesInvoice, { id }, context);
      },

      /** What its pages must show. */
      assert: {
        /** The setup's first step shows what was `entered`. */
        async matchesEntered() {
          await app.goto(`${setup}/details`);
          await ui.form("contract").shows(contract.entered);
        },
        /** What all of its term bills. */
        async hasValue(value: number) {
          await app.goto(`/x/contract/${contract.id}/details`);
          await ui.sees("Contract value", usd(value));
        },
        /** Whether a run has recognized the month `date` is in, or it is planned. */
        async hasMonth(date: string, status: "Planned" | "Recognized") {
          await app.goto(`/x/contract/${contract.id}/details`);
          await ui.in("row", { holding: monthOf(date) }).sees(status);
        },
        async hasStatus(status: string) {
          await app.goto(`/x/contract/${contract.id}/details`);
          await ui.status().sees(status);
        }
      }
    };
  }
});
