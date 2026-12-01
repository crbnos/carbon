// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { unique } from "@carbon/testing/helpers";
import { test } from "../test.ts";

test.describe("sales.rental-agreement", { session: "user" }, () => {
  test("a unit out of stock is rented to a customer, through every step of the setup", async ({
    carbon
  }) => {
    const supplier = await carbon.supplier.create();
    await supplier.requestApproval();
    await supplier.approve();
    const part = await carbon.part.create({ itemTrackingType: "Serial" });
    const serialNumber = unique("SN").replace(" ", "-");
    const purchase = await carbon.purchaseOrder.create({ supplier });
    await purchase.addLine({
      part,
      purchaseQuantity: 1,
      supplierUnitPrice: 900
    });
    await purchase.finalize();
    const receipt = await purchase.receive();
    await receipt.enterSerials(part, [serialNumber]);
    await receipt.post();
    const unit = await part.capitalize({ serialNumber });

    const customer = await carbon.customer.create({
      customerTypeId: "Commercial"
    });
    const agreement = await carbon.rentalAgreement.create({ customer });
    await agreement.assert.matchesEntered();
    await agreement.addUnit(unit);
    await agreement.assert.cannotActivate(/ has no rate\.$/);
    await agreement.setRate(serialNumber, 1500);
    await agreement.activate();

    await agreement.assert.hasStatus("Active");
  });
});
