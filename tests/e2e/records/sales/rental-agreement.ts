// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  bindRecord,
  defineRecord,
  faker,
  form,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { rentalAgreementValidator } from "~/modules/sales/sales.models";
import { receipt } from "../inventory/receipt.ts";
import { shipment } from "../inventory/shipment.ts";
import { usd } from "../made-up.ts";
import type { Customer } from "./sales-order.ts";

const details =
  form<TestFormInput<typeof rentalAgreementValidator>>("rentalAgreement");

export const rentalAgreement = defineRecord({
  name: "rentalAgreement",

  /** The setup's first step; the agreement is a draft until it is activated. */
  async create({ app, ui }, { customer }: { customer: Customer }) {
    await app.goto("/x/rental-agreement/new");
    const entered = await ui.save(details, {
      customerId: customer.name,
      customerLocationId: customer.location,
      locationId: "Headquarters",
      salesPersonId: any,
      notes: faker.lorem.sentence()
    });
    return { id: await ui.recordId("rental-agreement"), entered };
  },

  actions: (agreement, context) => {
    const { app, ui } = context;
    const setup = `/x/rental-agreement/${agreement.id}/setup`;
    return {
      /** Adds a unit of the fleet, which has no rate yet. */
      async addUnit(unit: { readableId: string }) {
        await app.goto(`${setup}/units`);
        await ui.press("Add Units");
        await ui.choose("Fleet Units", unit.readableId);
        await ui.press("Add", { saves: true });
      },

      /** What a unit, by its serial number, rents for a month. */
      async setRate(serialNumber: string, rate: number) {
        await app.goto(`${setup}/units`);
        await ui.enter(serialNumber, "Rate", rate);
        // The rent of every unit, once the cell is saved.
        await ui.in("status").sees(usd(rate));
      },

      /** Goes through the rest of the setup, and starts the rental. */
      async activate() {
        await app.goto(`${setup}/units`);
        await ui.press("Next");
        await ui.type("Deposit", faker.number.int({ min: 100, max: 900 }));
        await ui.press("Next");
        await ui.press("Next");
        await ui.sees("Every unit has a rate.");
        await ui.press("Activate");
        await ui.press("Activate", { saves: true });
      },

      /** Drafts a shipment of every unit still to deliver, and opens it. */
      async deliver() {
        await app.goto(`/x/rental-agreement/${agreement.id}/details`);
        await ui.press("Deliver", { saves: true });
        const id = await ui.recordId("shipment");
        return bindRecord(shipment, { id }, context);
      },

      /** Drafts a receipt of every unit on rent, and opens it. */
      async return() {
        await app.goto(`/x/rental-agreement/${agreement.id}/details`);
        await ui.press("Return", { saves: true });
        const id = await ui.recordId("receipt");
        return bindRecord(receipt, { id }, context);
      },

      /** What its pages must show. */
      assert: {
        /** The setup's first step shows what was `entered`. */
        async matchesEntered() {
          await app.goto(`${setup}/details`);
          await ui.form("rentalAgreement").shows(agreement.entered);
        },
        /** Its last step lists `reason` against activating it. */
        async cannotActivate(reason: RegExp) {
          await app.goto(`${setup}/review`);
          await ui.sees(reason);
        },
        async hasStatus(status: string) {
          await app.goto(`/x/rental-agreement/${agreement.id}/details`);
          await ui.status().sees(status);
        }
      }
    };
  }
});
