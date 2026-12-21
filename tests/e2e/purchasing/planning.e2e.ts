// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Carbon, test } from "../test.ts";

test.describe("purchasing.planning", () => {
  test("a bought part with no stock is suggested an order of its reorder quantity", async ({
    carbon
  }) => {
    const part = await carbon.part.create();
    await part.reorderAt({ point: 10, quantity: 25 });

    await part.recalculatePlanning();

    // None in stock is under the reorder point of 10, and one order of 25
    // lifts it above.
    await part.assert.isPlanned("purchasing", /^Order 25$/);
  });

  // Each starts this week and takes a week to buy, so it would start
  // before today and is rescheduled from today before it is ordered.
  const orderedPart = async (carbon: Carbon) => {
    const supplier = await carbon.approvedSupplier();
    const part = await carbon.part.create();
    await part.setLeadTime(7);
    await part.buyFrom(supplier);
    await part.reorderAt({ point: 10, quantity: 25 });
    await part.recalculatePlanning();
    await part.orderFromPlanning("purchasing");
    return part;
  };

  test("ordering a suggestion makes a planned purchase order of it", async ({
    carbon
  }) => {
    const part = await orderedPart(carbon);

    await part.assert.drawerShows("purchasing", /^PO\d{6}$/);
  });

  test("a purchase order nothing needs is removed by applying its Cancel", async ({
    carbon
  }) => {
    const part = await orderedPart(carbon);
    await part.reorderByHand();
    await part.recalculatePlanning();

    await part.applyFromPlanning("purchasing", "Cancel");

    // Its line is deleted: nothing is left to project. The chart's own line,
    // not the "No data yet" heading a failed load shows too.
    await part.assert.drawerShows("purchasing", /No planning data/);
  });

  test("a dismissed suggestion stays dismissed until it is reopened", async ({
    carbon
  }) => {
    const part = await carbon.part.create();
    await part.reorderAt({ point: 10, quantity: 25 });
    await part.recalculatePlanning();

    await part.dismissFromPlanning("Order", true);
    await part.recalculatePlanning();
    await part.assert.planningLineShows("Order", "Dismissed");

    await part.dismissFromPlanning("Order", false);
    await part.assert.planningLineShows("Order", /^Order 25 for /);
  });

  test("a firmed planned order stays firm until it is unfirmed", async ({
    carbon
  }) => {
    const part = await carbon.part.create();
    await part.reorderAt({ point: 10, quantity: 25 });
    await part.recalculatePlanning();

    await part.firmPlannedOrder(true);
    await part.recalculatePlanning();
    await part.assert.isFirm(true);

    await part.firmPlannedOrder(false);
    await part.assert.isFirm(false);
  });
});
