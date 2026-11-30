// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { isUnroutedWellKnownPath, wellKnownRoutePaths } from "./well-known";

describe("wellKnownRoutePaths", () => {
  it("reads .well-known routes out of the build manifest", () => {
    const paths = wellKnownRoutePaths({
      "routes/[.]well-known.oauth-protected-resource": {
        path: ".well-known/oauth-protected-resource"
      },
      "routes/[.]well-known.mcp[.]json": { path: ".well-known/mcp.json" },
      "routes/_public+/login": { path: "login" },
      root: { path: undefined }
    });

    expect([...paths].sort()).toEqual([
      "/.well-known/mcp.json",
      "/.well-known/oauth-protected-resource"
    ]);
  });

  it("survives a missing or empty manifest", () => {
    expect(wellKnownRoutePaths(undefined).size).toBe(0);
    expect(wellKnownRoutePaths({}).size).toBe(0);
  });
});

describe("isUnroutedWellKnownPath", () => {
  const routed = new Set(["/.well-known/oauth-protected-resource"]);

  it("short-circuits probes with no route", () => {
    for (const path of [
      "/.well-known/security.txt",
      "/.well-known/apple-app-site-association",
      "/.well-known/appspecific/com.chrome.devtools.json"
    ]) {
      expect(isUnroutedWellKnownPath(path, routed), path).toBe(true);
    }
  });

  it("lets a routed path through to the router", () => {
    // The regression: this returned an empty 204 in production, so the MCP
    // endpoint's 401 pointed clients at a URL that answered with nothing.
    expect(
      isUnroutedWellKnownPath("/.well-known/oauth-protected-resource", routed)
    ).toBe(false);
  });

  it("leaves every other path alone", () => {
    for (const path of ["/login", "/api/mcp", "/.env", "/x/.well-known/foo"]) {
      expect(isUnroutedWellKnownPath(path, routed), path).toBe(false);
    }
  });
});
