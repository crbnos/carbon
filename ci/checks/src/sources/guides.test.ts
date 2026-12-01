// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { frontmatterPaths } from "./guides";

describe("frontmatterPaths", () => {
  it("reads a block list, quoted or not, with each glob's line", () => {
    expect(
      frontmatterPaths(
        '---\ndescription: x\npaths:\n  - "apps/erp/app/routes/x+/shipment+/**"\n  - packages/kv/**\n---\n\n# Shipments\n'
      )
    ).toEqual([
      { glob: "apps/erp/app/routes/x+/shipment+/**", line: 4 },
      { glob: "packages/kv/**", line: 5 }
    ]);
  });

  it("reads an inline list", () => {
    expect(
      frontmatterPaths(
        '---\npaths: ["packages/database/supabase/migrations/**", "packages/kv/**"]\n---\n'
      )
    ).toEqual([
      { glob: "packages/database/supabase/migrations/**", line: 2 },
      { glob: "packages/kv/**", line: 2 }
    ]);
  });

  it("reads nothing outside the frontmatter", () => {
    expect(frontmatterPaths("# Notes\n\npaths:\n  - nowhere/**\n")).toEqual([]);
    expect(
      frontmatterPaths("---\ndescription: x\n---\n\npaths:\n  - nowhere/**\n")
    ).toEqual([]);
  });
});
