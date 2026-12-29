// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import config from "../../../../oxlint.config";
import plugin from "./plugin";

describe("the carbon oxlint plugin", () => {
  // A rule nobody turns on reports nothing and fails nothing.
  it("has each of its rules turned on as an error in oxlint.config.ts", () => {
    const errors = (config.overrides ?? [])
      .flatMap(({ rules }) => Object.entries(rules ?? {}))
      .filter(([id, level]) => id.startsWith("carbon/") && level === "error")
      .map(([id]) => id.slice("carbon/".length));
    expect([...new Set(errors)].sort()).toEqual(
      Object.keys(plugin.rules).sort()
    );
  });
});
