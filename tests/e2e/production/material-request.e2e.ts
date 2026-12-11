// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { mesPage } from "../context.ts";
import { test } from "../test.ts";

test.describe("production.material-request", () => {
  test("a feeder with none in stock asks purchasing for it once, and the requisition reaches the buyer's queue", async ({
    ui,
    carbon
  }) => {
    const { app } = carbon;
    // Nothing in stock: no bin at the location holds it.
    const material = await carbon.part.create({
      defaultStorageUnitId: undefined
    });
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 1 });
    const operation = await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.addMaterial({
      part: material,
      quantity: 3,
      operation: operation.entered.description
    });
    await job.release();
    await operation.requestMaterial(material, 3);

    await app.goto(mesPage("/x/material-requests"));
    await ui.line(material.readableId).press("Deliver");
    const delivery = ui.in("dialog");
    await delivery.sees("No bin at this location holds this part.");
    await delivery.press("Request purchase", { saves: true });
    await ui.sees("Sent to purchasing");
    await delivery.sees("Purchasing has been asked for this part.");
    await delivery.lacks("Request purchase");

    // Opened again, it remembers: no second requisition is offered.
    await delivery.press("Cancel");
    await ui.line(material.readableId).press("Deliver");
    await ui.in("dialog").sees("Purchasing has been asked for this part.");

    await app.goto("/x/purchasing/requisitions");
    await ui.in("row", { holding: material.readableId }).sees(job.readableId);
  });
});
