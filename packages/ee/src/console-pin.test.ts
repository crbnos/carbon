// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// A PIN pins in as its person at any console, and a coworker tries the obvious
// codes first, so an admin may choose a PIN but not an easy one.

import { describe, expect, it } from "vitest";
import { consolePinSchema, nextConsolePin } from "./console-pin";

describe("a chosen console PIN", () => {
  it.each([
    ["0000", "one digit four times"],
    ["7777", "one digit four times"],
    ["1234", "a run up"],
    ["6789", "a run up"],
    ["4321", "a run down"],
    ["3210", "a run down"],
    ["1212", "two digits taking turns"],
    ["6969", "two digits taking turns"],
    ["2580", "straight down the keypad"],
    ["0852", "straight up the keypad"],
    ["1900", "a year"],
    ["1985", "a year"],
    ["2099", "a year"]
  ])("%s is refused: %s", (pin) => {
    expect(consolePinSchema.safeParse(pin).error?.issues).toEqual([
      expect.objectContaining({
        message:
          "This PIN is easy to guess. Avoid repeated digits or pairs (1111, 1212), runs (1234, 4321), keypad lines (2580) and years"
      })
    ]);
  });

  it.each(["4821", "3907", "1899", "2100", "1357"])("%s is allowed", (pin) => {
    expect(consolePinSchema.safeParse(pin)).toEqual({
      success: true,
      data: pin
    });
  });
});

describe("a generated console PIN", () => {
  it("skips easy draws, so Carbon never gives a PIN an admin could not choose", () => {
    const draws = [1234, 1985, 821];
    expect(nextConsolePin(() => draws.shift()!)).toBe("0821");
  });
});
