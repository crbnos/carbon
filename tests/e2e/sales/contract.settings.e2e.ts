// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { inDays } from "../records/made-up.ts";
import { test } from "../test.ts";

test.describe("sales.contract", () => {
  // In order: a contract confirmed while a run is open leaves the run out of date.
  test.describe.configure({ mode: "default" });

  test("a service is contracted to a customer, through every step of the setup", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const contract = await carbon.contract.create({ customer });
    await contract.assert.matchesEntered();

    const { name } = await carbon.service.create();
    await contract.addService({ service: name, rate: 250 });
    await contract.confirm();

    await contract.assert.hasStatus("Active");
    // 250.00 a month for the year a contract lasts.
    await contract.assert.hasValue(3000);
  });

  test("a contract's month is recognized by a run, until the run is reversed", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const contract = await carbon.contract.create({ customer });
    const { name } = await carbon.service.create();
    await contract.addService({ service: name, rate: 250 });
    await contract.confirm();
    const invoice = await contract.invoice();
    await invoice.post();
    await contract.assert.hasMonth(inDays(0), "Planned");

    const run = await carbon.revenueRun.create({ date: inDays(0) });
    await run.recalculate();
    await run.post();
    await run.assert.hasStatus("Posted");
    await contract.assert.hasMonth(inDays(0), "Recognized");

    await run.reverse();
    await run.assert.hasStatus("Draft");
    await contract.assert.hasMonth(inDays(0), "Planned");
    await run.delete();
  });

  test("an amendment from the start date reprices the contract's whole term", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const contract = await carbon.contract.create({ customer });
    const { name: service } = await carbon.service.create();
    await contract.addService({ service, rate: 250 });
    await contract.confirm();

    await contract.amendRate({ service, rate: 300, date: inDays(0) });
    // 300.00 a month for the year it lasts.
    await contract.assert.hasValue(3600);
  });

  test("a cancellation ends the contract and credits the time it had invoiced after the end", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const contract = await carbon.contract.create({ customer });
    const { name: service } = await carbon.service.create();
    await contract.addService({ service, rate: 250 });
    await contract.confirm();
    const invoice = await contract.invoice();
    await invoice.post();

    const credit = await contract.cancel({ endDate: inDays(1) });
    await credit.assert.hasStatus("Draft");
    await credit.post();
    await credit.assert.hasStatus("Posted");
    await contract.assert.isCancelled();
  });

  test("a contract set to Post has the jobs server post each invoice it drafts", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const contract = await carbon.contract.create({ customer });
    const { name: service } = await carbon.service.create();
    await contract.addService({ service, rate: 250 });
    await contract.confirm();
    await contract.postInvoicesAutomatically();

    const invoice = await contract.invoice();
    await invoice.assert.becomes("Submitted");
  });

  test("an invoice that bills again what a voided one billed waits for review", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const contract = await carbon.contract.create({ customer });
    const { name: service } = await carbon.service.create();
    await contract.addService({ service, rate: 250 });
    await contract.confirm();
    await contract.postInvoicesAutomatically();
    const invoice = await contract.invoice();
    // Nothing holds it, so the jobs server posts it.
    await invoice.assert.becomes("Submitted");

    await invoice.void();
    await contract.draftInvoices();
    await contract.assert.needsReview();
  });

  test("an invoice that credits a lower rate for time already billed waits for review", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const contract = await carbon.contract.create({ customer });
    const { name: service } = await carbon.service.create();
    await contract.addService({ service, rate: 250 });
    await contract.confirm();
    await contract.postInvoicesAutomatically();
    const invoice = await contract.invoice();
    // Nothing holds it, so the jobs server posts it.
    await invoice.assert.becomes("Submitted");

    await contract.amendRate({ service, rate: 200, date: inDays(0) });
    await contract.draftInvoices();
    await contract.assert.needsReview();
  });

  test("a sales order's chosen service lines move to a contract, and the order invoices the rest", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const moved = await carbon.service.create();
    const kept = await carbon.service.create();
    const order = await carbon.salesOrder.create({ customer });
    for (const service of [moved, kept]) {
      await order.addLine({
        part: { readableId: service.name },
        saleQuantity: 1,
        unitPrice: 120,
        // A service runs over its own dates instead.
        requestedDate: undefined,
        promisedDate: undefined
      });
    }
    await order.confirm();

    const contract = await order.createContract({ leaving: kept.name });
    // A draft: its page is still the setup, with the service moved to it.
    await contract.assert.hasService(moved.name);

    const invoice = await order.invoice();
    await invoice.assert.billsOnly(kept.name, moved.name);
  });
});
