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
  // Which parts may come off the shelf is the posting's call, not the form's.
  it.each(["Water Spider", "Shelf"])("takes %s for the replacement", (who) => {
    expect(scrap(who)).toBe(true);
  });

  it.each(["", "Bin"])("refuses a replacement of %j", (who) => {
    expect(scrap(who)).toBe(false);
  });
});
