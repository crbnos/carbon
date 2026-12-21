// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { removeStaleSkillCopies } from "./skills.js";

const checkout = (files: string[]) => {
  const root = mkdtempSync(join(tmpdir(), "crbn-skills-"));
  for (const file of files) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), "");
  }
  return root;
};

describe("removeStaleSkillCopies", () => {
  it("removes the copied skills and Markdown rules, and keeps a .rules file", () => {
    const root = checkout([
      ".codex/skills/fix/SKILL.md",
      ".codex/rules/testing.md",
      ".codex/rules/date-handling.md",
      ".codex/rules/mine.rules"
    ]);
    expect(removeStaleSkillCopies(root)).toBe(3);
    expect(existsSync(join(root, ".codex/skills"))).toBe(false);
    expect(existsSync(join(root, ".codex/rules/testing.md"))).toBe(false);
    expect(existsSync(join(root, ".codex/rules/mine.rules"))).toBe(true);
  });

  it("removes the rules folder once it is empty, and does nothing in a clean checkout", () => {
    const root = checkout([".codex/rules/testing.md"]);
    expect(removeStaleSkillCopies(root)).toBe(1);
    expect(existsSync(join(root, ".codex/rules"))).toBe(false);
    expect(removeStaleSkillCopies(root)).toBe(0);
  });
});
