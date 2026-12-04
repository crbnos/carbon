// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  bindRecord,
  faker,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type {
  warehouseTransferLineValidator,
  warehouseTransferValidator
} from "~/modules/inventory/inventory.models";
import { Receipt } from "./receipt.ts";
import { Shipment } from "./shipment.ts";

const newTransfer =
  form<TestFormInput<typeof warehouseTransferValidator>>("warehouseTransfer");
const newLine = form<TestFormInput<typeof warehouseTransferLineValidator>>(
  "warehouseTransfer.line"
);

async function create(
  { app, ui }: RecordContext,
  input: { from: string; to: string }
) {
  await app.goto("/x/warehouse-transfer/new");
  const entered = await ui.save(newTransfer, {
    reference: unique("WT").replace(" ", "-"),
    fromLocationId: input.from,
    toLocationId: input.to,
    notes: faker.lorem.sentence()
  });
  return { id: await ui.recordId("warehouse-transfer"), entered };
}

/** Stock on its way from one location to another. */
export class WarehouseTransfer extends TestRecord<Made<typeof create>> {
  static readonly recordName = "warehouseTransfer";
  static readonly create = create;

  private get page() {
    return `/x/warehouse-transfer/${this.made.id}/details`;
  }

  async addLine(input: { part: { readableId: string }; quantity: number }) {
    await this.app.goto(this.page);
    await this.ui.press("Add Line");
    await this.ui.save(newLine, {
      itemId: input.part.readableId,
      quantity: input.quantity,
      notes: faker.lorem.sentence()
    });
  }

  /** It can then be shipped. */
  async confirm() {
    await this.app.goto(this.page);
    await this.ui.press("Confirm", { saves: true });
  }

  /** Starts a shipment from where it leaves. A draft until posted. */
  async ship() {
    await this.app.goto(this.page);
    await this.ui.press("Ship", { saves: true });
    const id = await this.ui.recordId("shipment");
    return bindRecord(Shipment, { id }, this.context);
  }

  /** Starts a receipt where it goes. A draft until posted. */
  async receive() {
    await this.app.goto(this.page);
    await this.ui.press("Receive", { saves: true });
    const id = await this.ui.recordId("receipt");
    return bindRecord(Receipt, { id }, this.context);
  }

  readonly assert = {
    matchesEntered: async () => {
      await this.app.goto(this.page);
      await this.ui.form("warehouseTransfer").shows(this.made.entered);
    },
    hasStatus: async (status: string) => {
      await this.app.goto(this.page);
      await this.ui.status().sees(status);
    }
  };
}
