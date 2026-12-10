// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Browser } from "../context.ts";
import {
  acknowledge,
  anotherScreen,
  helpSheet,
  startConsole
} from "../records/production/help-call.ts";
import { companySettings } from "../records/settings/company-settings.ts";
import { addOperator } from "../records/users/operator.ts";
import { type Carbon, test } from "../test.ts";

/**
 * Runs `steps` with the company's console mode on, which operators need
 * (turning it on makes their employee type), then turns it off from
 * `desk`, another screen of the test's user that never becomes a console: a
 * console cannot open the ERP's settings.
 */
async function withConsoleMode(
  carbon: Carbon,
  steps: (desk: Browser) => Promise<void>
) {
  const desk = await anotherScreen(carbon);
  await carbon.settings.consoleMode(true);
  try {
    await steps(desk);
  } finally {
    await companySettings(desk).consoleMode(false);
  }
}

/** A released job's operation at `workCenter`, ready for the MES. */
async function operationAt(
  carbon: Carbon,
  workCenter: { name: string; process: string }
) {
  const part = await carbon.part.create({ replenishmentSystem: "Make" });
  const job = await carbon.job.create({ part, quantity: 1 });
  const operation = await carbon.operation.create({ job, workCenter });
  await job.release();
  return operation;
}

test.describe("production.help-call", () => {
  test("an operator at a console calls for help with Alt+H, sees without reloading that someone is coming, and can take the call back", async ({
    carbon
  }) => {
    const operation = await operationAt(
      carbon,
      await carbon.setup.workCenter()
    );
    await withConsoleMode(carbon, async (desk) => {
      const operator = await addOperator(carbon);
      await operation.openInMes();
      await startConsole(carbon, operator);
      const help = helpSheet(carbon);
      await help.open();
      // On an operation, the reasons that hand off to a flow are offered too.
      await help.assert.offers([
        "Need a tool",
        "Machine problem",
        "Quality problem",
        "Need a supervisor"
      ]);
      await help.call("Need a supervisor");
      await help.assert.showsCall("Need a supervisor", /^Waiting /);

      await acknowledge(desk, operator.name);
      await help.assert.showsCall("Need a supervisor", / is coming$/);

      await help.cancel("Need a supervisor");
      await help.assert.hasNoCalls();
    });
  });

  test("a console offers no Maintenance help at a work center maintenance has taken down", async ({
    carbon
  }) => {
    const { process } = await carbon.setup.workCenter();
    // A work center of its own: other tests schedule on the shared one.
    const down = await carbon.workCenter.create({ process });
    const operation = await operationAt(carbon, down);
    const dispatch = await carbon.maintenanceDispatch.create({
      workCenterId: down.name,
      oeeImpact: "Down"
    });
    await dispatch.start();

    await withConsoleMode(carbon, async () => {
      const operator = await addOperator(carbon);
      await operation.openInMes();
      await startConsole(carbon, operator);
      const help = helpSheet(carbon);
      await help.open();
      await help.assert.offers(
        ["Need a tool", "Quality problem", "Need a supervisor"],
        { not: ["Machine problem"] }
      );
    });
  });
});
