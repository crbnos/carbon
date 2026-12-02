// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  bindRecord,
  defineRecord,
  faker,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type {
  warehouseTransferLineValidator,
  warehouseTransferValidator
} from "~/modules/inventory/inventory.models";
import { receipt } from "./receipt.ts";
import { shipment } from "./shipment.ts";

const newTransfer =
  form<TestFormInput<typeof warehouseTransferValidator>>("warehouseTransfer");
const newLine = form<TestFormInput<typeof warehouseTransferLineValidator>>(
  "warehouseTransfer.line"
);

/** Stock on its way from one location to another. */
export const warehouseTransfer = defineRecord({
  name: "warehouseTransfer",

  async create({ app, ui }, input: { from: string; to: string }) {
    await app.open("/x/warehouse-transfer/new");
    const entered = await ui.save(newTransfer, {
      reference: unique("WT").replace(" ", "-"),
      fromLocationId: input.from,
      toLocationId: input.to,
      notes: faker.lorem.sentence()
    });
    return { id: await ui.recordId("warehouse-transfer"), entered };
  },

  actions: (transfer, context) => {
    const { app, ui } = context;
    const page = `/x/warehouse-transfer/${transfer.id}/details`;
    return {
      async addLine(input: { part: { readableId: string }; quantity: number }) {
        await app.open(page);
        await ui.press("Add Line");
        await ui.save(newLine, {
          itemId: input.part.readableId,
          quantity: input.quantity,
          notes: faker.lorem.sentence()
        });
      },
      /** It can then be shipped. */
      async confirm() {
        await app.open(page);
        await ui.press("Confirm", { saves: true });
      },
      /** Starts a shipment from where it leaves. A draft until posted. */
      async ship() {
        await app.open(page);
        await ui.press("Ship", { saves: true });
        const id = await ui.recordId("shipment");
        return bindRecord(shipment, { id }, context);
      },
      /** Starts a receipt where it goes. A draft until posted. */
      async receive() {
        await app.open(page);
        await ui.press("Receive", { saves: true });
        const id = await ui.recordId("receipt");
        return bindRecord(receipt, { id }, context);
      },
      assert: {
        async matchesEntered() {
          await app.open(page);
          await ui.form("warehouseTransfer").shows(transfer.entered);
        },
        async hasStatus(status: string) {
          await app.open(page);
          await ui.status().sees(status);
        }
      }
    };
  }
});
