// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  bindRecord,
  faker,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { rentalAgreementValidator } from "~/modules/sales/sales.models";
import { Receipt } from "../inventory/receipt.ts";
import { Shipment } from "../inventory/shipment.ts";
import { usd } from "../made-up.ts";
import type { Customer } from "./sales-order.ts";

const details =
  form<TestFormInput<typeof rentalAgreementValidator>>("rentalAgreement");

/** The setup's first step; the agreement is a draft until it is activated. */
async function create(
  { app, ui }: RecordContext,
  { customer }: { customer: Customer }
) {
  await app.goto("/x/rental-agreement/new");
  const entered = await ui.save(details, {
    customerId: customer.name,
    customerLocationId: customer.location,
    locationId: "Headquarters",
    salesPersonId: any,
    notes: faker.lorem.sentence()
  });
  return { id: await ui.recordId("rental-agreement"), entered };
}

export class RentalAgreement extends TestRecord<Made<typeof create>> {
  static readonly recordName = "rentalAgreement";
  static readonly create = create;

  private get setup() {
    return `/x/rental-agreement/${this.made.id}/setup`;
  }

  /** Adds a unit of the fleet, which has no rate yet. */
  async addUnit(unit: { readableId: string }) {
    const { ui } = this;
    await this.app.goto(`${this.setup}/units`);
    await ui.press("Add Units");
    await ui.choose("Fleet Units", unit.readableId);
    await ui.press("Add", { saves: true });
  }

  /** What a unit, by its serial number, rents for a month. */
  async setRate(serialNumber: string, rate: number) {
    await this.app.goto(`${this.setup}/units`);
    await this.ui.enter(serialNumber, "Rate", rate);
    // The rent of every unit, once the cell is saved.
    await this.ui.in("status").sees(usd(rate));
  }

  /** Goes through the rest of the setup, and starts the rental. */
  async activate() {
    const { ui } = this;
    await this.app.goto(`${this.setup}/units`);
    await ui.press("Next");
    await ui.type("Deposit", faker.number.int({ min: 100, max: 900 }));
    await ui.press("Next");
    await ui.press("Next");
    await ui.sees("Every unit has a rate.");
    await ui.press("Activate");
    await ui.press("Activate", { saves: true });
  }

  /** Drafts a shipment of every unit still to deliver, and opens it. */
  async deliver() {
    await this.app.goto(`/x/rental-agreement/${this.made.id}/details`);
    await this.ui.press("Deliver", { saves: true });
    const id = await this.ui.recordId("shipment");
    return bindRecord(Shipment, { id }, this.context);
  }

  /** Drafts a receipt of every unit on rent, and opens it. */
  async return() {
    await this.app.goto(`/x/rental-agreement/${this.made.id}/details`);
    await this.ui.press("Return", { saves: true });
    const id = await this.ui.recordId("receipt");
    return bindRecord(Receipt, { id }, this.context);
  }

  /** What its pages must show. */
  readonly assert = {
    /** The setup's first step shows what was `entered`. */
    matchesEntered: async () => {
      await this.app.goto(`${this.setup}/details`);
      await this.ui.form("rentalAgreement").shows(this.made.entered);
    },
    /** Its last step lists `reason` against activating it. */
    cannotActivate: async (reason: RegExp) => {
      await this.app.goto(`${this.setup}/review`);
      await this.ui.sees(reason);
    },
    hasStatus: async (status: string) => {
      await this.app.goto(`/x/rental-agreement/${this.made.id}/details`);
      await this.ui.status().sees(status);
    }
  };
}
