// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCheck, type SourceFile, type Violation } from "../../check";

/** Every tracked `.claude/skills/<name>/SKILL.md`, with its text. */
export function loadSkills(root: string): SourceFile[] {
  return execFileSync("git", ["ls-files", "--cached", "-z", ".claude/skills"], {
    cwd: root,
    encoding: "utf8"
  })
    .split("\0")
    .filter((path) => /^\.claude\/skills\/[^/]+\/SKILL\.md$/.test(path))
    .map((file) => ({
      file,
      contents: readFileSync(join(root, file), "utf8")
    }));
}

// A harness finds a skill by its frontmatter. Text above the frontmatter hides
// the description, and pnpm links a skill under its folder name, so a `name:`
// that differs registers the skill under two names.
export const skillFrontmatter = defineCheck({
  id: "skill-frontmatter",
  description:
    "Every .claude/skills/<name>/SKILL.md opens with frontmatter on line 1, and its name: is the folder name.",
  provenance: {
    deprecates:
      "a SKILL.md with text above its frontmatter or a name that is not its folder",
    replacedBy: "frontmatter on line 1 with name: equal to the folder name",
    since: "2026-12-02",
    guards: {
      rule: ".claude/skills/writing-skills/SKILL.md",
      reason:
        "A harness reads the description from the frontmatter and lists the skill by its folder, so either mistake hides the skill or names it twice"
    }
  },
  reads: { skills: loadSkills },
  rule() {
    return ({ skills }) => {
      const out: Violation[] = [];
      for (const { file, contents } of skills) {
        const folder = file.split("/")[2] ?? "";
        const lines = contents.split("\n");
        if (lines[0]?.trim() !== "---") {
          out.push({
            file,
            line: 1,
            snippet: lines[0] ?? "",
            message: `${file} does not open with frontmatter: make "---" its first line.`
          });
          continue;
        }
        const end = lines.indexOf("---", 1);
        const at = lines.findIndex(
          (line, i) => i > 0 && (end < 0 || i < end) && /^name:/.test(line)
        );
        const name = (lines[at] ?? "")
          .replace(/^name:\s*/, "")
          .trim()
          .replace(/^(["'])(.*)\1$/, "$2");
        if (name === folder) continue;
        out.push({
          file,
          line: at < 0 ? 1 : at + 1,
          snippet: at < 0 ? "" : (lines[at] ?? ""),
          message: `${file} names itself "${name}" but sits in the folder "${folder}": make name: ${folder}.`
        });
      }
      return out;
    };
  }
});
