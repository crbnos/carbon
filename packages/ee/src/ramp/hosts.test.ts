// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  planRampEnvironmentMove,
  rampHosts,
  storedRampEnvironment
} from "./hosts";

// docs.ramp.com/developer-api/v1/authorization and /developer-api/v1/sandbox.
const production = {
  authorizeUrl: "https://app.ramp.com/v1/authorize",
  apiHost: "https://api.ramp.com"
};

describe("Ramp hosts by stored environment", () => {
  it("uses the sandbox consent and API hosts for a sandbox connection", () => {
    expect(rampHosts("sandbox")).toEqual({
      authorizeUrl: "https://demo.ramp.com/v1/authorize",
      apiHost: "https://demo-api.ramp.com"
    });
  });

  // Every connection stored before the choice existed was made in production,
  // and a sandbox token is refused there, so nothing reaches the sandbox by
  // omission.
  it.each(["production", undefined] as const)(
    "uses production for %j",
    (environment) => {
      expect(rampHosts(environment)).toEqual(production);
    }
  );
});

describe("the environment stored in raw Ramp metadata", () => {
  it("reads a sandbox connection as the sandbox", () => {
    expect(
      storedRampEnvironment({ credentials: { environment: "sandbox" } })
    ).toBe("sandbox");
  });

  // A row staged before its first connect, or stored before the choice.
  it.each([
    undefined,
    null,
    {},
    { pendingApp: { environment: "sandbox" } },
    { credentials: { type: "oauth2" } },
    { credentials: { environment: "production" } }
  ])("reads %j as production", (metadata) => {
    expect(storedRampEnvironment(metadata)).toBe("production");
  });
});

describe("what a grant in another environment does to the stored connection", () => {
  it.each([
    // [stored, next, outcome]
    [undefined, "production", "unchanged"],
    [undefined, "sandbox", "moved"],
    [{ active: true, environment: "production" }, "production", "unchanged"],
    [{ active: true, environment: "sandbox" }, "sandbox", "unchanged"],
    // Only an uninstall removes Carbon's connection and webhook at Ramp.
    [{ active: true, environment: "production" }, "sandbox", "locked"],
    [{ active: true, environment: "sandbox" }, "production", "locked"],
    [{ active: false, environment: "production" }, "sandbox", "moved"],
    [{ active: false, environment: "sandbox" }, "production", "moved"]
  ] as const)("stored %j, granted in %s: %s", (stored, next, outcome) => {
    expect(planRampEnvironmentMove(stored, next)).toBe(outcome);
  });
});
