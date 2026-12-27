// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { unique } from "@carbon/testing/helpers";
import { test } from "../test.ts";

test.describe("production.rework-from-stock", () => {
  test("a rework job takes a serial already in stock", async ({ carbon }) => {
    const part = await carbon.part.create({ itemTrackingType: "Serial" });
    // The CSV import takes two rows at least: the job reworks one of them.
    const [serial, other] = [unique("SN"), unique("SN")];
    await part.importOpeningSerials("Headquarters", [serial, other]);

    const job = await carbon.reworkJob.create({ part, serial });

    await job.assert.reworks();
  });
});
