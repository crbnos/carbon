// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import {
  buildManifestDigest,
  serializeManifestDigest
} from "../../../../../../../scripts/lib/manifest-digest";
import { OPERATIONS } from "../../v1+/lib/operations.server";

// The committed digest is the runtime catalog's: what the API and the MCP
// publish, one line per operation. `pnpm generate:mcp` rewrites it (and the
// gitignored `tool-metadata.json` the docs read) through this test.
const tools = OPERATIONS.map(
  ({ fn: _fn, publish: _publish, ...entry }) => entry
);

it("the committed manifest digest is the catalog's", async () => {
  await expect(
    serializeManifestDigest(buildManifestDigest(tools))
  ).toMatchFileSnapshot("./tool-manifest.digest.json");

  if (process.env.CARBON_WRITE_MANIFEST) {
    writeFileSync(
      resolve(__dirname, "./tool-metadata.json"),
      JSON.stringify({
        totalTools: tools.length,
        modules: new Set(tools.map((t) => t.module)).size,
        tools
      })
    );
  }
});
