// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { faker } from "@carbon/testing/helpers";
import { test } from "../test.ts";

/** A 1 × 1 PNG: the smallest picture a browser draws. */
const pixel = {
  name: "reference.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  )
};

test.describe("production.step-images", () => {
  test("a picture added to a job's step is shown to the operator in the MES, and opens full size", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 1 });
    const operation = await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    const step = faker.commerce.productAdjective();
    await operation.addStep({ name: step, image: pixel });
    await job.release();

    await operation.assert.showsStepImageInMes(step);
  });
});
