// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { usd } from "../records/made-up.ts";
import { test } from "../test.ts";

test.describe("service.serviceJobEstimate", () => {
  test("a service job's estimate prints the company's Service Estimate template", async ({
    carbon
  }) => {
    const rates = await carbon.setup.laborRates();
    const customer = await carbon.customer.create();
    const job = await carbon.serviceJob.create({ customer });
    // An estimate with no lines has nothing to preview.
    await job.addLaborEstimate(1, usd(rates.bill));

    // The template is the whole company's: put its title back, whatever happens.
    await carbon.settings.templateTitle(
      "serviceJobEstimate",
      "Estimate",
      "Repair quotation"
    );
    try {
      await job.assert.estimatePrints("Repair quotation");
    } finally {
      await carbon.settings.templateTitle(
        "serviceJobEstimate",
        "Estimate",
        "Estimate"
      );
    }
  });
});
