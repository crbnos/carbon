// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";
import { test } from "../test.ts";

test.describe("items.supersession", () => {
  test("a part superseded by a part superseded in turn warns of the chain", async ({
    carbon
  }) => {
    const [first, second, third] = [
      await carbon.part.create(),
      await carbon.part.create(),
      await carbon.part.create()
    ];

    // A part cannot follow itself.
    await expect(first.supersede({ successor: first })).rejects.toThrow(
      `does not list ${first.readableId}`
    );

    await first.supersede({ successor: second });
    await second.supersede({ successor: third });

    await second.assert.supersedes(first, "Prefer New");
    await first.assert.warnsOfChain(
      `${first.readableId} → ${second.readableId} → ${third.readableId}`
    );
  });

  test("a job made after a part is superseded takes its successor instead", async ({
    carbon
  }) => {
    const retired = await carbon.part.create();
    const successor = await carbon.part.create();
    const assembly = await carbon.part.create({ replenishmentSystem: "Make" });
    await assembly.addMaterial({ part: retired, quantity: 1 });
    await retired.supersede({ successor, conversionFactor: 2 });

    const job = await carbon.job.create({ part: assembly, quantity: 1 });

    await job.assert.takes(successor, retired);
  });
});
