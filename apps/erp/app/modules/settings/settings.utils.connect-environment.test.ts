// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { connectEnvironmentBadge } from "./settings.utils";

describe("connectEnvironmentBadge", () => {
  const step = {
    environments: [
      { id: "production", label: "Production" },
      { id: "sandbox", label: "Sandbox" }
    ]
  };

  it("names an install in an environment other than the first", () => {
    expect(connectEnvironmentBadge(step, "sandbox")).toEqual({
      id: "sandbox",
      label: "Sandbox"
    });
  });

  // The first is where every connection made before the choice is.
  it.each([
    ["the first environment", "production"],
    ["no environment", undefined],
    ["an environment the step does not have", "staging"]
  ])("names none for %s", (_label, environment) => {
    expect(connectEnvironmentBadge(step, environment)).toBeUndefined();
  });

  it("names none without a connect step", () => {
    expect(connectEnvironmentBadge(undefined, "sandbox")).toBeUndefined();
  });
});
