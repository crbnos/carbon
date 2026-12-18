// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Carbon must never hand out a PIN an admin is not allowed to choose. A correct
// generator cannot fail this; one that stops skipping easy PINs gives about 31
// in 1,000.

import { describe, expect, it } from "vitest";
import { consolePinSchema } from "./console-pin";
import { generateConsolePin } from "./console.server";

describe("a generated console PIN", () => {
  it("is never one an admin could not choose", () => {
    const refused = Array.from({ length: 1000 }, generateConsolePin).filter(
      (pin) => !consolePinSchema.safeParse(pin).success
    );

    expect(refused).toEqual([]);
  });
});
