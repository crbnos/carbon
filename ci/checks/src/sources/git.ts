// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { execFileSync } from "node:child_process";

export function git(root: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"]
  });
}

export function show(root: string, ref: string, file: string): string | null {
  try {
    return git(root, ["show", `${ref}:${file}`]);
  } catch {
    return null;
  }
}

/**
 * The commit `<base>...HEAD` diffs against: their merge base. A shallow CI
 * checkout of a pull request has none — its HEAD is GitHub's merge commit
 * with no history — but that commit's first parent is the base tip it merged
 * into, so the diff against that parent is exactly the pull request's change.
 * Failing both, `<base>` itself.
 */
export function diffBase(
  root: string,
  base: string,
  note: (message: string) => void
): string | null {
  try {
    return git(root, ["merge-base", base, "HEAD"]).trim();
  } catch {
    // Parent lines are in the commit object even when the parents are not.
    const parents = [
      ...git(root, ["cat-file", "-p", "HEAD"]).matchAll(/^parent (\w+)$/gm)
    ].map((m) => m[1] as string);
    const first = parents[0];
    if (parents.length > 1 && first) {
      try {
        git(root, ["cat-file", "-e", `${first}^{commit}`]);
        note(
          `no merge base with ${base} (shallow clone); diffing the merge commit against its first parent`
        );
        return first;
      } catch {
        // The base tip was not fetched; fall through.
      }
    }
    try {
      const tip = git(root, ["rev-parse", "--verify", `${base}^{commit}`]);
      note(
        `no merge base with ${base} (shallow clone); diffing against ${base} itself`
      );
      return tip.trim();
    } catch {
      return null;
    }
  }
}

/**
 * The commits the staged commit will have as parents: HEAD, and during a
 * merge the merged tip too. A file is new to the commit only when it is new
 * against each of them; what the merged branch brought in is its own change.
 */
export function stagedParents(root: string): string[] {
  try {
    git(root, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]);
    return ["HEAD", "MERGE_HEAD"];
  } catch {
    return ["HEAD"];
  }
}
