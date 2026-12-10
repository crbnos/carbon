// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { rampHosts } from "./hosts";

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
  it.each([undefined, null, "", "production", "Sandbox", "demo"])(
    "uses production for %j",
    (environment) => {
      expect(rampHosts(environment)).toEqual(production);
    }
  );
});
