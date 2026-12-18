// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  isConsoleOperatorEmail,
  requiresItarEntityCertification
} from "./const";

describe("requiresItarEntityCertification", () => {
  it("normalizes case and padding, so the gate cannot be dodged by formatting", () => {
    expect(requiresItarEntityCertification("Chase@Carbon.MS")).toBe(false);
    expect(requiresItarEntityCertification("  chase@carbon.ms  ")).toBe(false);
  });

  it("requires the entity Rider from customer accounts", () => {
    expect(requiresItarEntityCertification("admin@customer.com")).toBe(true);
    expect(requiresItarEntityCertification("ops@defense-primes.mil")).toBe(
      true
    );
  });
});

describe("isConsoleOperatorEmail", () => {
  it("is a Console Operator account's synthetic email, in any case", () => {
    expect(
      isConsoleOperatorEmail(
        "0b6e2c1a-5b1e-4f7e-9d2a-1c3e5f7a9b0d@console.internal"
      )
    ).toBe(true);
    expect(isConsoleOperatorEmail("OP@Console.Internal")).toBe(true);
  });
});
