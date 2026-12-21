// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCheck, type SourceFile } from "../../check";
import { loadTypescriptFiles } from "../../sources/typescript";

const PACKAGE = "tests/e2e/package.json";

const browserTests = (root: string): SourceFile[] =>
  loadTypescriptFiles(root, ["tests/e2e"]);

const listed = (root: string): string[] =>
  Object.keys(
    (
      JSON.parse(readFileSync(join(root, PACKAGE), "utf8")) as {
        devDependencies?: Record<string, string>;
      }
    ).devDependencies ?? {}
  );

/** The packages a file loads when it runs, with the line of each import. An
 *  `import type`, and an import whose every name is a `type`, are erased
 *  before it runs. */
export function loadedPackages(
  source: string
): { name: string; line: number }[] {
  const found: { name: string; line: number }[] = [];
  for (const match of source.matchAll(
    /^(?:import|export)\s+(type\s+)?([^;]*?)from\s+"([^"]+)"/gms
  )) {
    const [, typeOnly, names = "", from = ""] = match;
    if (from.startsWith(".") || from.startsWith("node:")) continue;
    const braced = names.trim().startsWith("{");
    const erased =
      Boolean(typeOnly) ||
      (braced &&
        names
          .trim()
          .replace(/^\{|\}$/g, "")
          .split(",")
          .every((name) => !name.trim() || name.trim().startsWith("type ")));
    if (erased) continue;
    found.push({
      name: from.startsWith("@")
        ? from.split("/").slice(0, 2).join("/")
        : (from.split("/")[0] ?? from),
      line: source.slice(0, match.index).split("\n").length
    });
  }
  return found;
}

// A test machine in CI installs @carbon/e2e-tests and @carbon/dev alone
// (browser-tests.yml): the apps come as images. A package a test loads that
// tests/e2e/package.json does not list resolves on a laptop, which has the
// whole workspace, and fails only on that machine.
export const e2eImportListed = defineCheck({
  reads: { tests: browserTests, listed },
  id: "e2e-import-listed",
  description:
    "A package a browser test loads when it runs is in tests/e2e/package.json",
  provenance: {
    deprecates:
      "a run-time import in tests/e2e of a package only the whole workspace installs",
    replacedBy:
      "adding the package to tests/e2e/package.json, or `import type` when only its types are used",
    since: "2026-12-03",
    guards: {
      rule: "tests/e2e/README.md",
      reason:
        "CI's test machines install only what that package lists, so the import fails there and nowhere else"
    }
  },
  rule() {
    return ({ tests, listed }) =>
      tests.flatMap(({ file, contents }) =>
        loadedPackages(contents)
          .filter(({ name }) => !listed.includes(name))
          .map(({ name, line }) => ({
            file,
            line,
            snippet: name,
            message: `${name} is loaded when this test runs, and ${PACKAGE} does not list it. Add it there, or use \`import type\` for types alone. See tests/e2e/README.md.`
          }))
      );
  }
});
