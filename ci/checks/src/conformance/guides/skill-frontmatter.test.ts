// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { skillFrontmatter } from "./skill-frontmatter";

const found = (file: string, contents: string) =>
  skillFrontmatter.find({ skills: [{ file, contents }] }).map((v) => v.message);

describe("skill-frontmatter", () => {
  it("skill-frontmatter flags text above the frontmatter and a name that is not the folder", () => {
    expect(
      found(".claude/skills/fix/SKILL.md", "# Fix\n---\nname: fix\n---\n")
    ).toEqual([
      '.claude/skills/fix/SKILL.md does not open with frontmatter: make "---" its first line.'
    ]);
    expect(
      found(
        ".claude/skills/fix/SKILL.md",
        "---\nname: bugfix\ndescription: x\n---\n"
      )
    ).toEqual([
      '.claude/skills/fix/SKILL.md names itself "bugfix" but sits in the folder "fix": make name: fix.'
    ]);
    expect(
      found(".claude/skills/fix/SKILL.md", "---\ndescription: x\n---\n")
    ).toEqual([
      '.claude/skills/fix/SKILL.md names itself "" but sits in the folder "fix": make name: fix.'
    ]);
  });

  it("accepts a quoted name and a name: line in the body", () => {
    expect(
      found(
        ".claude/skills/fix/SKILL.md",
        '---\nname: "fix"\ndescription: x\n---\n\nname: other\n'
      )
    ).toEqual([]);
  });
});
