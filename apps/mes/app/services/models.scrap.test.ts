// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { scrapPartsValidator } from "./models";

const scrap = (replacement: string) =>
  scrapPartsValidator.safeParse({
    jobOperationId: "op_1",
    lines: JSON.stringify([
      { materialId: "mat_1", itemId: "itm_1", quantity: 1 }
    ]),
    scrapReasonId: "rsn_1",
    replacement,
    idempotencyKey: "key_1"
  }).success;

describe("scrapPartsValidator", () => {
  it("sends the water spider for the replacement", () => {
    expect(scrap("Water Spider")).toBe(true);
  });

  it("refuses to send the operator to the shelf", () => {
    expect(scrap("Shelf")).toBe(false);
  });
});
