// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expectRefusal } from "@carbon/testing/result";
import { testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import {
  addItemPredecessor,
  setItemSourcing,
  updateMaterial
} from "~/modules/items/items.server";

// The system actor passes every gate and no handle is reachable: each refusal
// comes before anything is read or written.
const ctx = () =>
  testContext({ actor: { type: "system", onBehalfOf: "user-1" } });

describe("setItemSourcing", () => {
  it.each<Parameters<typeof setItemSourcing>[1]>([
    { ids: ["i1"] },
    { ids: ["i1"], replenishmentSystem: "Make", sourcingType: "Drop Ship" }
  ])(
    "refuses a call that sets none, or more than one, of the three fields",
    async (input) => {
      const result = await setItemSourcing(ctx(), input);
      expect(expectRefusal(result)).toMatchObject({ category: "validation" });
    }
  );
});

describe("updateMaterial", () => {
  it("refuses an empty readable id instead of reading it as left out", async () => {
    const result = await updateMaterial(ctx(), {
      id: "i1",
      readableId: "",
      replenishmentSystem: "Buy",
      defaultMethodType: "Pull from Inventory",
      itemTrackingType: "Inventory",
      unitOfMeasureCode: "EA"
    });

    expect(expectRefusal(result)).toMatchObject({ category: "validation" });
  });
});

describe("addItemPredecessor", () => {
  it("refuses a part as its own predecessor", async () => {
    const result = await addItemPredecessor(ctx(), {
      itemId: "new-part",
      predecessorItemId: "new-part",
      supersessionMode: "Consume First",
      conversionFactor: 1
    });

    expect(expectRefusal(result)).toMatchObject({ category: "rule" });
  });
});
