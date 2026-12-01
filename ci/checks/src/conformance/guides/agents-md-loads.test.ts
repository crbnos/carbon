// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { SourceFile } from "../../check";
import { agentsMdLoads } from "./agents-md-loads";

const found = (guides: SourceFile[]) =>
  agentsMdLoads
    .find({ repo: { guides, tracked: [], generated: [] } })
    .map((v) => `${v.file}:${v.line} ${v.snippet}`);

const guide = (file: string, contents = "# Guide\n") => ({ file, contents });

describe("agents-md-loads", () => {
  it("agents-md-loads flags an AGENTS.md with no CLAUDE.md beside it", () => {
    expect(found([guide("crates/optimize/AGENTS.md")])).toEqual([
      "crates/optimize/AGENTS.md:0 crates/optimize/CLAUDE.md"
    ]);
  });

  it("flags a CLAUDE.md that does not import the AGENTS.md beside it", () => {
    expect(
      found([
        guide("packages/kv/AGENTS.md"),
        guide("packages/kv/CLAUDE.md", "# kv\n\nSee AGENTS.md.\n")
      ])
    ).toEqual(["packages/kv/CLAUDE.md:1 packages/kv/CLAUDE.md"]);
  });

  it("accepts a CLAUDE.md of @AGENTS.md, and the root AGENTS.md alone", () => {
    expect(
      found([
        guide("AGENTS.md"),
        guide("packages/kv/AGENTS.md"),
        guide("packages/kv/CLAUDE.md", "@AGENTS.md\n")
      ])
    ).toEqual([]);
  });
});
