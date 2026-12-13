// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

// The editor plays steps over the part's converted 3D model, which only the
// assembler service makes: its writes are tested in
// tests/integration/production/assembly-instruction-steps.test.ts.
test.describe("production.assembly-instruction", () => {
  test("an assembly instruction is made only for a part with a 3D model", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });

    await carbon.assemblyInstructions.assert.needModelOf(part);
  });
});
