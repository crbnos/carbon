// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SourceFile } from "../check";

// ci is not listed: the tests in ci/checks read source and migration text, by
// design.
const TEST_DIRS = ["apps", "packages", "scripts", "docs/content", "tests"];

/**
 * Every git-tracked vitest file under `dirs`, repo-relative and sorted, and
 * with `fixtures` the shared `*-test-fixture.ts(x)` files those tests import.
 * Tracked only, so node_modules and build output never appear; a tracked file
 * deleted from the working tree is skipped.
 */
export function loadTestFiles(
  root: string,
  dirs: string[] = TEST_DIRS,
  { fixtures = false }: { fixtures?: boolean } = {}
): SourceFile[] {
  const suffixes = fixtures
    ? ["test.ts", "test.tsx", "-test-fixture.ts", "-test-fixture.tsx"]
    : ["test.ts", "test.tsx"];
  const pathspecs = dirs.flatMap((dir) =>
    suffixes.map((suffix) =>
      suffix.startsWith("-")
        ? `:(glob)${dir}/**/*${suffix}`
        : `:(glob)${dir}/**/*.${suffix}`
    )
  );
  const out = execFileSync(
    "git",
    ["ls-files", "--cached", "-z", "--", ...pathspecs],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
  );
  return out
    .split("\0")
    .filter((path) => path.length > 0 && existsSync(join(root, path)))
    .sort()
    .map((path) => ({
      file: path,
      contents: readFileSync(join(root, path), "utf8")
    }));
}
