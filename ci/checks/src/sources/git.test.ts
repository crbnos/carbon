// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stagedParents } from "./git";

describe("stagedParents", () => {
  let root: string;
  const run = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
      {
        cwd: root,
        stdio: "ignore"
      }
    );
  const commit = (file: string, message: string) => {
    writeFileSync(join(root, file), message);
    run("add", file);
    run("commit", "-q", "-m", message);
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "staged-parents-"));
    run("init", "-q", "-b", "main");
    commit("a.txt", "first");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("is HEAD alone outside a merge", () => {
    expect(stagedParents(root)).toEqual(["HEAD"]);
  });

  it("adds the merged tip while a merge waits to be committed", () => {
    run("checkout", "-q", "-b", "other");
    commit("b.txt", "theirs");
    run("checkout", "-q", "main");
    commit("c.txt", "ours");
    run("merge", "--no-commit", "--no-ff", "other");
    expect(stagedParents(root)).toEqual(["HEAD", "MERGE_HEAD"]);
  });
});
