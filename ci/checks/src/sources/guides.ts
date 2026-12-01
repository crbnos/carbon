// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SourceFile } from "../check";

export type Guides = {
  /** Every tracked `AGENTS.md`, `CLAUDE.md` and `.claude/rules/*.md`, with its text. */
  guides: SourceFile[];
  /** Every tracked file, repo-relative and sorted. */
  tracked: string[];
  /** The paths the root `.gitignore` names literally: files a build generates. */
  generated: string[];
};

/**
 * The agent guides and rules, and every git-tracked file they may name. One
 * `git ls-files` lists both. Tracked only, so a local plan never counts as a
 * file that exists; a tracked file deleted from the working tree is skipped.
 * A generated file counts when the root `.gitignore` names it.
 */
export function loadGuides(root: string): Guides {
  const tracked = execFileSync("git", ["ls-files", "--cached", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024
  })
    .split("\0")
    .filter((path) => path.length > 0 && existsSync(join(root, path)))
    .sort();
  const guides = tracked
    .filter(
      (path) =>
        /(?:^|\/)(?:AGENTS|CLAUDE)\.md$/.test(path) ||
        /^\.claude\/rules\/[^/]+\.md$/.test(path)
    )
    .map((path) => ({
      file: path,
      contents: readFileSync(join(root, path), "utf8")
    }));
  const gitignore = join(root, ".gitignore");
  const generated = (
    existsSync(gitignore) ? readFileSync(gitignore, "utf8") : ""
  )
    .split("\n")
    .map((line) => line.trim().replace(/^\//, "").replace(/\/$/, ""))
    .filter((line) => line && !/^[#!]|[*?[\]]/.test(line));
  return { guides, tracked, generated };
}
