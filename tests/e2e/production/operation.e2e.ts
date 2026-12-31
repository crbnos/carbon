// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  openAsTheBrowser,
  reopenFromThisSite,
  scanWithCamera
} from "../camera.ts";
import { expect, test } from "../test.ts";

test.describe("production.operation", () => {
  test("a new operation stays open after its first save, its steps unlocked", async ({
    carbon,
    ui
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 1 });
    await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });

    await expect(ui.named("Steps")).toBeEnabled();
  });

  test("another operation can be added right after a new one's first save", async ({
    carbon,
    ui
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 1 });
    await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });

    await expect(ui.action("job.addOperation").locator).toBeEnabled();
  });

  test("a job released in the ERP is made in the MES", async ({ carbon }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    const operation = await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();

    await operation.start();
    await operation.logCompleted(3);

    await operation.assert.hasProgressInMes({
      timer: /^Labor running/,
      completed: "3 of 5"
    });
  });

  test("a traveler's Start code scanned with a phone's camera starts the timer once the operator confirms", async ({
    carbon
  }) => {
    const workCenter = await carbon.setup.workCenter();
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    const operation = await carbon.operation.create({ job, workCenter });
    await job.release();

    await scanWithCamera(carbon.page, await operation.startLink("Machine"));
    await reopenFromThisSite(carbon.page);
    // A machine has one machine time: the start ends what runs there.
    await carbon.ui.sees(
      `Ends any Machine timer running on ${workCenter.name}, and any Setup or Labor timer on this operation`
    );
    await carbon.ui.press("Start Machine", { saves: true });

    await operation.assert.hasProgressInMes({
      timer: /^Machine running/,
      completed: "0 of 5"
    });
  });

  test("a traveler's Start code opened as a typed address starts the timer only once the operator confirms", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    const operation = await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();

    // A typed address, a bookmark and Safari opening a link the iPhone
    // Camera read all arrive as a load the browser started itself.
    await openAsTheBrowser(carbon.page, await operation.startLink("Labor"));
    await carbon.ui.press("Start Labor", { saves: true });

    await operation.assert.hasProgressInMes({
      timer: /^Labor running/,
      completed: "0 of 5"
    });
  });

  test("a traveler's Complete code scanned with a phone's camera records one unit once the operator confirms", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    const operation = await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();

    await scanWithCamera(carbon.page, await operation.endLink());
    await reopenFromThisSite(carbon.page);
    await carbon.ui.sees("Records 1");
    await carbon.ui.press("Complete", { saves: true });

    await operation.assert.hasProgressInMes({ completed: "1 of 5" });
  });

  test("a traveler's Start code scanned with a phone's camera while signed out still asks after sign-in", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    const operation = await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();
    const link = await operation.startLink("Labor");
    const phone = await carbon.browser.new();

    // The MES layout sends a signed-out person to sign in before the route
    // runs, and the return arrives from this site: the link it returns to
    // must already hold the confirm.
    await scanWithCamera(phone.page, link);
    const signIn = new URL(phone.page.url());
    expect(signIn.pathname).toBe("/login");
    expect(signIn.searchParams.get("redirectTo")).toBe(
      `${new URL(link).pathname}?type=Labor&confirm=1`
    );
  });
});
