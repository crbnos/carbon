// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { unique } from "@carbon/testing/helpers";
import { type Carbon, test } from "../test.ts";

/** A serial unit, bought, received and capitalized into the rental fleet. */
async function fleetUnit(carbon: Carbon) {
  const supplier = await carbon.approvedSupplier();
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
  return { unit, serialNumber };
}

test.describe("sales.rental-agreement", () => {
  test("a unit out of stock is rented to a customer, through every step of the setup", async ({
    carbon
  }) => {
    const { unit, serialNumber } = await fleetUnit(carbon);

    const customer = await carbon.customer.create();
    const agreement = await carbon.rentalAgreement.create({ customer });
    await agreement.assert.matchesEntered();
    await agreement.addUnit(unit);
    await agreement.assert.cannotActivate(/ has no rate\.$/);
    await agreement.setRate(serialNumber, 1500);
    await agreement.activate();

    await agreement.assert.hasStatus("Active");
  });

  test("a rented unit is on rent once its shipment posts, and back once its receipt posts", async ({
    carbon
  }) => {
    const { unit, serialNumber } = await fleetUnit(carbon);
    const customer = await carbon.customer.create();
    const agreement = await carbon.rentalAgreement.create({ customer });
    await agreement.addUnit(unit);
    await agreement.setRate(serialNumber, 1500);
    await agreement.activate();
    await agreement.assert.hasStatus("To Deliver");

    const shipment = await agreement.deliver();
    await shipment.post();
    await shipment.assert.hasStatus("Posted");
    await agreement.assert.hasStatus("On Rent");

    const receipt = await agreement.return();
    await receipt.post();
    await receipt.assert.hasStatus("Posted");
    await agreement.assert.hasStatus("Returned");
  });
});
