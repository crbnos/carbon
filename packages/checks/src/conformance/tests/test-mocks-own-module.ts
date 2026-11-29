// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join } from "node:path";
import { defineCheck, eachFile } from "../../check";
import { loadTestFiles } from "../../sources/test-files";
import { lineOf } from "../../sources/text";

// A test that mocks its own module's neighbours pins the wiring between them:
// it passes while the rule is wrong and fails when the code is reorganised.
// A workspace package (`@carbon/...`) is ours as much as `./x` is. A mock of a
// package that nothing here depends on resolves to nothing: it never applies,
// and the test says otherwise. An installed third-party package and a Node
// built-in are left alone: they are where a process reaches the outside.
// See .claude/rules/testing.md.
export const testMocksOwnModule = defineCheck({
  reads: {
    files: loadTestFiles,
    // What each package.json depends on, by its directory ("" for the root).
    dependencies: (root) =>
      new Map(
        execFileSync("git", ["ls-files", "-z", "--", "*package.json"], {
          cwd: root,
          encoding: "utf8"
        })
          .split("\0")
          .filter((path) => path.length > 0 && existsSync(join(root, path)))
          .map((path) => {
            const manifest: Record<string, Record<string, string>> = JSON.parse(
              readFileSync(join(root, path), "utf8")
            );
            const dir = dirname(path);
            return [
              dir === "." ? "" : dir,
              new Set(
                [
                  "dependencies",
                  "devDependencies",
                  "peerDependencies",
                  "optionalDependencies"
                ].flatMap((field) => Object.keys(manifest[field] ?? {}))
              )
            ] as const;
          })
      )
  },
  id: "test-mocks-own-module",
  description:
    "Tests do not vi.mock a first-party module, or one that resolves to nothing",
  provenance: {
    deprecates:
      "vi.mock of ./, ../, ~/ or @carbon/ modules to reach the logic under test",
    replacedBy:
      "a pure function tested by value, or a database test (.claude/rules/testing.md)",
    since: "2026-10-25"
  },
  rule() {
    const mock = /\bvi\.(mock|doMock)\(\s*(?:import\(\s*)?(["'`])([^"'`]+)\2/g;
    const isOwn = (specifier: string) =>
      /^(?:\.{1,2}|~|@carbon)\//.test(specifier);
    const packageOf = (specifier: string) =>
      specifier
        .split("/")
        .slice(0, specifier.startsWith("@") ? 2 : 1)
        .join("/");

    return ({ files, dependencies }) => {
      /** Whether the file's own package, or the root's, depends on it. */
      const resolves = (file: string, name: string) => {
        if (dependencies.get("")?.has(name)) return true;
        let dir = dirname(file);
        while (dir !== "." && !dependencies.has(dir)) dir = dirname(dir);
        return dependencies.get(dir)?.has(name) ?? false;
      };
      return eachFile(files, (file, contents) =>
        [...contents.matchAll(mock)].flatMap((match) => {
          const [, call, , specifier = ""] = match;
          const own = isOwn(specifier);
          if (
            !own &&
            (isBuiltin(specifier) || resolves(file, packageOf(specifier)))
          ) {
            return [];
          }
          return [
            {
              file,
              line: lineOf(contents, match.index),
              snippet: `vi.${call}("${specifier}")`,
              message: own
                ? "Do not mock our own modules; extract the decision into a pure function and test it by value (.claude/rules/testing.md → Mocks)"
                : "This mock resolves to nothing: neither the file's package.json nor the root's depends on it. Delete it (.claude/rules/testing.md → Mocks)"
            }
          ];
        })
      );
    };
  }
});
