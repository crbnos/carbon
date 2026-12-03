// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp } from "@carbon/testing/helpers";
import { inDays, usd } from "../records/made-up.ts";
import { setLaborRates } from "../records/service/service-job.ts";
import { test } from "../test.ts";

const NO_RATES =
  "Labor rates are not set. Time cannot be logged or billed until they are.";

test.describe("service.serviceJob", () => {
  // In order: the first test clears the company's labor rates, which the
  // others bill at, and a revenue run accrues every job's earned time.
  test.describe.configure({ mode: "default" });

  test("time cannot be logged or billed until the company sets its labor rates", async ({
    carbon,
    page,
    baseURL,
    ui
  }) => {
    const app = createApp(page, baseURL ?? "");
    const rates = await carbon.setup.laborRates();
    await setLaborRates({ app, ui }, {});
    const customer = await carbon.customer.create();
    const before = await carbon.serviceJob.create({ customer });
    await before.assert.warns(NO_RATES, "MES");
    await before.assert.warns(NO_RATES);

    // The warning leads to the rates.
    await ui.press("Set rates");
    await ui.sees("Labor rates");
    await setLaborRates({ app, ui }, rates);

    // A job opened before then has no bill rate of its own; one opened after
    // copies the company's.
    await before.assert.warns(
      "This job has no bill rate. Set Bill Rate in its properties before its time can be billed."
    );
    const after = await carbon.serviceJob.create({ customer });
    await after.assert.hasBillRate(usd(rates.bill), { locked: false });
  });

  test("an estimate bills labor at the job's rate, which is fixed once the estimate is sent", async ({
    carbon
  }) => {
    await carbon.setup.laborRates();
    const customer = await carbon.customer.create();
    const job = await carbon.serviceJob.create({ customer });
    await job.setBillRate(110);
    await job.assert.hasBillRate("$110.00", { locked: false });

    // 2 h x 110.00.
    const line = await job.addLaborEstimate(2, "$110.00");
    await job.assert.hasEstimateLine(line.description ?? "", "2 h × $110.00");
    await job.assert.hasEstimateLine(line.description ?? "", "$220.00");
    // What the customer is sent prints the same.
    await job.assert.estimatePrints(
      line.description ?? "",
      "2 h $110.00 / h $220.00",
      "Total $220.00"
    );

    await job.sendEstimate();
    await job.assert.hasStatus("Awaiting Approval");
    await job.assert.hasBillRate("$110.00", { locked: true });

    await job.acceptEstimate();
    await job.assert.hasStatus("In Progress");
  });

  test("logged time posts its cost at the company's cost rate, and a change posts the difference", async ({
    carbon
  }) => {
    await carbon.setup.laborRates();
    const customer = await carbon.customer.create();
    const job = await carbon.serviceJob.create({ customer });

    // 1.5 h x 40.00 moves from labor absorption to cost of goods sold.
    await job.logTime(1.5);
    await job.assert.hasTimeJournal({
      "5010": { debit: 60 },
      "5060": { credit: 60 }
    });
    // The 0.5 h more, at 40.00.
    await job.changeTime(1.5, 2);
    await job.assert.hasTimeJournal(
      { "5010": { debit: 20 }, "5060": { credit: 20 } },
      { adjusted: true }
    );

    // A job with time is not cancelled.
    await job.assert.cannotCancel(
      "Remove the time entries and return the parts first."
    );
  });

  test("a fixed price job is completed only with its price", async ({
    carbon,
    ui
  }) => {
    await carbon.setup.laborRates();
    const customer = await carbon.customer.create();
    const job = await carbon.serviceJob.create({
      customer,
      billingMethod: "Fixed Price"
    });
    await job.start();

    await ui.press("Complete");
    await ui.sees("This Fixed Price job has no price.");
    await ui.press("Complete");
    await ui.sees("Fixed price is required");
    await job.complete(500);
    await job.assert.hasStatus("Completed");
  });

  test("completing a job stops the clock a technician left running in the MES", async ({
    carbon,
    ui
  }) => {
    await carbon.setup.laborRates();
    const customer = await carbon.customer.create();
    const job = await carbon.serviceJob.create({ customer });
    await job.start();
    await job.startClockInMes();

    await job.assert.hasStatus("In Progress");
    await ui.press("Complete");
    await ui.sees("A clock is still running on this job.");
    await ui.press("Stop clock and complete", { saves: true });
    await job.assert.hasStatus("Completed");
  });

  test("a run accrues a job's billable time, and the job's invoice clears the accrual", async ({
    carbon,
    ui
  }) => {
    const rates = await carbon.setup.laborRates();
    const customer = await carbon.customer.create();
    const job = await carbon.serviceJob.create({ customer });
    await job.start();
    await job.logTime(3);

    // 3 h x 95.00 earned and not yet billed.
    const run = await carbon.revenueRun.create({ date: inDays(0) });
    await ui.sees("Accruals", usd(3 * rates.bill));
    await run.post();
    await run.assert.hasStatus("Posted");

    await job.complete();
    const invoice = await job.invoice();
    await ui.sees("Labor");
    await invoice.post();
    await job.assert.hasStatus("Invoiced");
    // What the customer owes replaces the accrued revenue, not sales again.
    await invoice.assert.hasJournal({
      "1110": { debit: 285 },
      "1145": { credit: 285 }
    });
  });
});
