// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// node integration-results.ts [--summary] <report dir> <tests root>
// Prints an integration run's report (with --summary, its counts and failures
// alone, for a comment) from what `crbn test --integration`
// wrote in the directory: `vitest.json` (Vitest's json reporter) and
// `sql.json`. CI runs it with Node alone.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderResultsTable } from "./results-table.ts";
import { integrationReport } from "./vitest-results.ts";

const summary = process.argv.includes("--summary");
const [dir = ".", testsRoot = "tests"] = process.argv
  .slice(2)
  .filter((argument) => argument !== "--summary");
const read = (name: string) => {
  const path = join(dir, name);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
};
const sourceRoot = process.env.CARBON_TEST_SOURCE_URL;
process.stdout.write(
  renderResultsTable(
    integrationReport(read("vitest.json"), read("sql.json") ?? [], testsRoot),
    {
      suite: "Integration tests",
      list: !summary,
      sourceUrl: sourceRoot
        ? (file, line) => `${sourceRoot}/${file}#L${line}`
        : undefined
    }
  )
);
