// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { buildMcpManifest } from "./manifest";

describe("buildMcpManifest", () => {
  const manifest = buildMcpManifest("https://app.carbon.ms");

  it("marks the Authorization header required and secret", () => {
    expect(manifest.remotes[0].headers[0]).toMatchObject({
      name: "Authorization",
      isRequired: true,
      isSecret: true
    });
  });
});
