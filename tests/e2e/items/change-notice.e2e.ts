// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";
import { test } from "../test.ts";

test.describe("items.changeNotice", () => {
  test("a new part's line drafts its properties and method, and supersedes nothing", async ({
    page,
    carbon
  }) => {
    const notice = await carbon.changeNotice.create();

    const { affectedId } = await notice.addNewPart();

    await notice.assert.itemShows(
      affectedId,
      "New",
      "Properties",
      /^Bill of Material/,
      /^Bill of Process/
    );
    // A new part has no predecessor, so there is no cutover to set.
    await expect(
      page.getByText("Part Supersession", { exact: true })
    ).toHaveCount(0);
  });

  test("a new part goes on the notice's bills of material while inactive, and the release activates it", async ({
    carbon
  }) => {
    const notice = await carbon.changeNotice.create();
    const { part: newPart } = await notice.addNewPart();
    const assembly = await carbon.part.create({ replenishmentSystem: "Make" });
    const { affectedId: version } = await notice.addVersionOf(assembly);

    // Not yet released: no job, order or other bill of material can use it.
    await newPart.assert.isActive(false);
    await notice.addMaterial(version, newPart);
    await notice.assert.hasMaterial(version, newPart);

    await notice.release();

    await notice.assert.hasStatus("Done");
    await newPart.assert.isActive(true);
    await newPart.assert.hasNoSupersession();
  });
});
