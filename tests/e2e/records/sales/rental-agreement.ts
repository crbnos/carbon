// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  defineRecord,
  faker,
  form,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { rentalAgreementValidator } from "~/modules/sales/sales.models";
import { usd } from "../made-up.ts";
import type { Customer } from "./sales-order.ts";

const details =
  form<TestFormInput<typeof rentalAgreementValidator>>("rentalAgreement");

export const rentalAgreement = defineRecord({
  name: "rentalAgreement",

  /** The setup's first step; the agreement is a draft until it is activated. */
  async create({ app, ui }, { customer }: { customer: Customer }) {
    await app.open("/x/rental-agreement/new");
    const entered = await ui.save(details, {
      customerId: customer.name,
      customerLocationId: customer.location,
      locationId: "Manufacturing Plant",
      salesPersonId: any,
      notes: faker.lorem.sentence()
    });
    return { id: await ui.recordId("rental-agreement"), entered };
  },

  actions: (agreement, { app, ui }) => {
    const setup = `/x/rental-agreement/${agreement.id}/setup`;
    return {
      /** Adds a unit of the fleet, which has no rate yet. */
      async addUnit(unit: { readableId: string }) {
        await app.open(`${setup}/units`);
        await ui.press("Add Units");
        await ui.choose("Fleet Units", unit.readableId);
        await ui.press("Add", { saves: true });
      },

      /** What a unit, by its serial number, rents for a month. */
      async setRate(serialNumber: string, rate: number) {
        await app.open(`${setup}/units`);
        await ui.enter(serialNumber, "Rate", rate);
        // The rent of every unit, once the cell is saved.
        await ui.in("status").sees(usd(rate));
      },

      /** Goes through the rest of the setup, and starts the rental. */
      async activate() {
        await app.open(`${setup}/units`);
        await ui.press("Next");
        await ui.type("Deposit", faker.number.int({ min: 100, max: 900 }));
        await ui.press("Next");
        await ui.press("Next");
        await ui.sees("Every unit has a rate.");
        await ui.press("Activate");
        await ui.press("Activate", { saves: true });
      },

      /** What its pages must show. */
      assert: {
        /** The setup's first step shows what was `entered`. */
        async matchesEntered() {
          await app.open(`${setup}/details`);
          await ui.form("rentalAgreement").shows(agreement.entered);
        },
        /** Its last step lists `reason` against activating it. */
        async cannotActivate(reason: RegExp) {
          await app.open(`${setup}/review`);
          await ui.sees(reason);
        },
        async hasStatus(status: string) {
          await app.open(`/x/rental-agreement/${agreement.id}/details`);
          await ui.status().sees(status);
        }
      }
    };
  }
});
