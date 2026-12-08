// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp } from "@carbon/testing/helpers";
import { setGoodsInStorage } from "../records/settings/goods-in-storage.ts";
import { test } from "../test.ts";

test.describe("quality.goods-in-storage", () => {
  test("received parts that need inspection go to the location's inspection storage unit", async ({
    page,
    baseURL,
    ui,
    carbon
  }) => {
    const inspection = await carbon.storageUnit.create();
    const rejected = await carbon.storageUnit.create();

    const context = { app: createApp(page, baseURL ?? ""), ui };
    // It is the whole company's: put back whatever happens.
    const before = await setGoodsInStorage(context, "Headquarters", {
      inspection: inspection.name,
      rejected: rejected.name
    });
    try {
      await ui.sees("Goods-in storage updated");

      const supplier = await carbon.approvedSupplier();
      const part = await carbon.part.create();
      await part.requireReceiptInspection(
        await carbon.inspectionPlan.create({ part })
      );
      const order = await carbon.purchaseOrder.create({ supplier });
      await order.addLine({ part, purchaseQuantity: 4, supplierUnitPrice: 9 });
      await order.finalize();
      const receipt = await order.receive();
      await receipt.assert.receivesInto(inspection.name);
    } finally {
      await setGoodsInStorage(context, "Headquarters", before);
    }
  });
});
