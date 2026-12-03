// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// node merge-results.ts [--summary] <report.json>...
// Prints the one report of a run split over machines; with --summary, its
// counts and failures alone, for a comment. CI runs it with
// Node alone, before anything is installed.

import { readFileSync } from "node:fs";
import { mergeReports, renderResultsTable } from "./results-table.ts";

const sourceRoot = process.env.CARBON_TEST_SOURCE_URL;
const summary = process.argv.includes("--summary");
const reports = process.argv
  .slice(2)
  .filter((argument) => argument !== "--summary")
  .map((path) => JSON.parse(readFileSync(path, "utf8")));
process.stdout.write(
  renderResultsTable(mergeReports(reports), {
    list: !summary,
    sourceUrl: sourceRoot
      ? (file, line) => `${sourceRoot}/${file}#L${line}`
      : undefined
  })
);
