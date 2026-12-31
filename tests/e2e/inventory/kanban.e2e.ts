// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";
import {
  openAsTheBrowser,
  openFromThisSite,
  reopenFromThisSite,
  scanWithCamera
} from "../camera.ts";
import { erpPage } from "../context.ts";
import { test } from "../test.ts";

/** A Replenish confirm's details: kanban ID, item, quantity 5, location and
 *  the storage unit it refills. */
function cardDetails(storageUnit: string) {
  const unit = storageUnit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^KB\\d+ · .+ · 5 · .+ · ${unit}$`);
}

test.describe("inventory.kanban", () => {
  test("a transfer kanban moves stock between two different storage units, in whole quantities", async ({
    carbon
  }) => {
    const part = await carbon.part.create();
    const shelf = await carbon.setup.storageUnit();

    const sameUnit = carbon.kanban.create({
      part,
      replenishmentSystem: "Transfer",
      fromStorageUnitId: shelf,
      storageUnitId: shelf,
      quantity: 5
    });
    await expect(sameUnit).rejects.toThrow(
      "From and to storage units must be different"
    );

    const other = (await carbon.storageUnit.create()).name;
    const partOfOne = carbon.kanban.create({
      part,
      replenishmentSystem: "Transfer",
      fromStorageUnitId: shelf,
      storageUnitId: other,
      quantity: 2.5
    });
    await expect(partOfOne).rejects.toThrow("Quantity must be a whole number");
  });

  test("scanning a transfer kanban releases a transfer of one quantity to its To storage unit", async ({
    carbon
  }) => {
    const part = await carbon.part.create();
    const shelf = await carbon.setup.storageUnit();
    const lineside = (await carbon.storageUnit.create()).name;
    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: shelf,
      quantity: 150
    });
    const kanban = await carbon.kanban.create({
      part,
      replenishmentSystem: "Transfer",
      fromStorageUnitId: shelf,
      storageUnitId: lineside,
      quantity: 5
    });

    const transfer = await kanban.scan();

    await transfer.assert.hasStatus("Released");
    await transfer.assert.shows(
      "Kanban",
      new RegExp(
        `^Kanban replenishment — ${part.readableId}, ${shelf} → ${lineside}, 5 EA\\. Signal: scan by .+\\.$`
      )
    );
  });

  test("a kanban card opened as the browser itself opens a link replenishes once the person confirms", async ({
    carbon
  }) => {
    const part = await carbon.part.create();
    const shelf = await carbon.setup.storageUnit();
    const lineside = (await carbon.storageUnit.create()).name;
    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: shelf,
      quantity: 150
    });
    const kanban = await carbon.kanban.create({
      part,
      replenishmentSystem: "Transfer",
      fromStorageUnitId: shelf,
      storageUnitId: lineside,
      quantity: 5
    });

    // Safari opens a link the iPhone Camera read as a load of its own, as it
    // opens a bookmark: nothing is replenished until Replenish.
    await openAsTheBrowser(
      carbon.page,
      new URL(await kanban.cardLink(), carbon.page.url()).href
    );
    await reopenFromThisSite(carbon.page);
    // The card's number tells two cards of one item at one location apart.
    await carbon.ui.sees(cardDetails(lineside));
    await carbon.ui.sees(`Releases a stock transfer from ${shelf}`);
    const transfer = await kanban.confirmScan();

    await transfer.assert.hasStatus("Released");
  });

  test("a kanban card opened by someone who may not view kanbans names the card and what replenishing makes", async ({
    carbon
  }) => {
    const part = await carbon.part.create();
    const shelf = await carbon.setup.storageUnit();
    const lineside = (await carbon.storageUnit.create()).name;
    const kanban = await carbon.kanban.create({
      part,
      replenishmentSystem: "Transfer",
      fromStorageUnitId: shelf,
      storageUnitId: lineside,
      quantity: 5
    });
    // Any employee may replenish a card; this one may view receipts only.
    const type = await carbon.employeeType.create([
      "Inventory",
      "Receipts: View"
    ]);
    const person = await carbon.employee.create({ employeeType: type.name });
    const them = await person.join();

    await openAsTheBrowser(them.page, erpPage(await kanban.cardLink()));
    await them.ui.sees(cardDetails(lineside));
    await them.ui.sees(`Releases a stock transfer from ${shelf}`);
  });

  test("a kanban's Start card opened from a Carbon page starts at once, and its Complete card scanned with a phone's camera asks in the MES, naming the card and what it records", async ({
    carbon
  }) => {
    // Its process completes all on scan: one Complete finishes the operation.
    const process = (await carbon.process.create({ completeAllOnScan: true }))
      .name;
    const workCenter = await carbon.workCenter.create({ process });
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const kanban = await carbon.kanban.create({
      part,
      replenishmentSystem: "Make",
      quantity: 5
    });
    const job = await kanban.scanForJob();
    const operation = await carbon.operation.create({ job, workCenter });
    await job.release();

    // Opened from a Carbon page, as a scanner typing into one does, the
    // card's hop to the MES is same-site: the timer starts at once.
    await openFromThisSite(carbon.page, await kanban.startCardLink());
    await operation.assert.hasProgressInMes({
      timer: /^Labor running/,
      completed: "0 of 5"
    });

    // The card forwards to the MES from this site: the MES asks only because
    // the card passed on the confirm, with its kanban ID.
    await scanWithCamera(carbon.page, await kanban.completeCardLink());
    await carbon.ui.sees(/^Kanban KB\d+ · /);
    await carbon.ui.sees("Records 5 and finishes the operation");
    await carbon.ui.press("Complete", { saves: true });
    // Its only operation finished, so the job completed.
    await job.assert.hasStatus("Completed");
  });

  test("a kanban card scanned with a phone's camera while signed out still asks after sign-in", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const kanban = await carbon.kanban.create({
      part,
      replenishmentSystem: "Make",
      quantity: 5
    });
    const phone = await carbon.browser.new();

    // Signing in returns to the link from this site, so the link it returns
    // to holds the confirm.
    const card = await kanban.startCardLink();
    await scanWithCamera(phone.page, card);
    const signIn = new URL(phone.page.url());
    expect(signIn.pathname).toBe("/login");
    expect(signIn.searchParams.get("redirectTo")).toBe(
      `${new URL(card).pathname}?confirm=1`
    );
  });

  test("a transfer kanban refills its To storage unit whenever it falls below the level", async ({
    carbon
  }) => {
    const part = await carbon.part.create();
    const shelf = await carbon.setup.storageUnit();
    const lineside = (await carbon.storageUnit.create()).name;
    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: shelf,
      quantity: 150
    });

    // Nothing is in the To unit, below the level of 3: one transfer of 5.
    const kanban = await carbon.kanban.create({
      part,
      replenishmentSystem: "Transfer",
      fromStorageUnitId: shelf,
      storageUnitId: lineside,
      quantity: 5,
      replenishmentLevel: 3
    });
    await kanban.assert.hasProjected(5);

    // 13 is not below a level of 10: no transfer.
    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: lineside,
      quantity: 8
    });
    await kanban.edit({ replenishmentLevel: 10 });
    await kanban.assert.hasProjected(13);

    // 9 is below 10: one more transfer of 5.
    await part.adjustInventory({
      adjustment: "Negative Adjustment",
      storageUnitId: lineside,
      quantity: 4
    });
    await kanban.assert.hasProjected(14);
  });
});
