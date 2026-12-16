// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A PIN or one-time code must be unguessable: exactly the digits asked for,
// with every digit equally likely.

import { describe, expect, it } from "vitest";
import { randomDigits } from "./random";

describe("randomDigits", () => {
  it.each([1, 4, 6, 12])("gives exactly %i digits", (length) => {
    expect(randomDigits(length)).toMatch(new RegExp(`^\\d{${length}}$`));
  });

  it("uses every digit from 0 to 9", () => {
    expect([...new Set(randomDigits(2000))].sort()).toEqual([
      "0",
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9"
    ]);
  });

  it.each([0, -1, 2.5, Number.NaN])("refuses a length of %s", (length) => {
    expect(() => randomDigits(length)).toThrow(RangeError);
  });
});
