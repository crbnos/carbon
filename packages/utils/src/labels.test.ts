// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { canResendToPrinter } from "./labels";

describe("canResendToPrinter", () => {
  it("refuses a 600 dpi label for a 203 dpi printer", () => {
    expect(canResendToPrinter("zpl", 600, 203)).toBe(false);
  });

  it.each([null, undefined])(
    "sends a label to a printer with no known dpi (%s)",
    (printerDpi) => {
      expect(canResendToPrinter("zpl", 203, printerDpi)).toBe(true);
    }
  );
});
