// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { SourceFile } from "../../check";
import { noClaudeMd } from "./no-claude-md";

const found = (guides: SourceFile[], local: string[] = []) =>
  noClaudeMd
    .find({ repo: { guides, tracked: [], generated: [] }, local })
    .map((v) => v.message);

const guide = (file: string, contents = "@AGENTS.md\n") => ({
  file,
  contents
});

describe("no-claude-md", () => {
  it("no-claude-md flags a CLAUDE.md at the root, in a folder and in .claude", () => {
    expect(
      found([
        guide("CLAUDE.md"),
        guide("packages/kv/CLAUDE.md"),
        guide(".claude/CLAUDE.md"),
        guide("apps/erp/.claude/CLAUDE.md")
      ])
    ).toEqual([
      "Delete CLAUDE.md and put its content in AGENTS.md: one CLAUDE.md stops Claude Code reading every AGENTS.md at or below the repo root (all of them).",
      "Delete packages/kv/CLAUDE.md and put its content in packages/kv/AGENTS.md: one CLAUDE.md stops Claude Code reading every AGENTS.md at or below packages/kv.",
      "Delete .claude/CLAUDE.md and put its content in AGENTS.md: one CLAUDE.md stops Claude Code reading every AGENTS.md at or below the repo root (all of them).",
      "Delete apps/erp/.claude/CLAUDE.md and put its content in apps/erp/AGENTS.md: one CLAUDE.md stops Claude Code reading every AGENTS.md at or below apps/erp."
    ]);
  });

  it("accepts AGENTS.md files, rules and a name that only ends in CLAUDE.md", () => {
    expect(
      found([
        guide("AGENTS.md", "# Carbon\n"),
        guide("packages/kv/AGENTS.md", "# kv\n"),
        guide(".claude/rules/concurrency.md", "# Concurrency\n"),
        guide("packages/kv/NOT-CLAUDE.md")
      ])
    ).toEqual([]);
  });

  it("no-claude-md flags a local file git does not track, and names a tracked one once", () => {
    expect(
      found(
        [guide("packages/kv/CLAUDE.md")],
        ["packages/kv/CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md"]
      )
    ).toEqual([
      "Delete packages/kv/CLAUDE.md and put its content in packages/kv/AGENTS.md: one CLAUDE.md stops Claude Code reading every AGENTS.md at or below packages/kv.",
      "Delete your local CLAUDE.local.md (git does not track it, so no pull removes it): it stops Claude Code reading every AGENTS.md at or below the repo root (all of them). Put what it says in AGENTS.md, or in ~/.claude/CLAUDE.md if it is only for you.",
      "Delete your local .claude/CLAUDE.md (git does not track it, so no pull removes it): it stops Claude Code reading every AGENTS.md at or below the repo root (all of them). Put what it says in AGENTS.md, or in ~/.claude/CLAUDE.md if it is only for you."
    ]);
  });
});
