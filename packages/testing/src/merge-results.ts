// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// node merge-results.ts <report.json>...
// Prints the one results table of a run split over machines. CI runs it with
// Node alone, before anything is installed.

import { readFileSync } from "node:fs";
import { mergeReports, renderResultsTable } from "./results-table.ts";

const sourceRoot = process.env.CARBON_TEST_SOURCE_URL;
const reports = process.argv
  .slice(2)
  .map((path) => JSON.parse(readFileSync(path, "utf8")));
process.stdout.write(
  renderResultsTable(mergeReports(reports), {
    sourceUrl: sourceRoot
      ? (file, line) => `${sourceRoot}/${file}#L${line}`
      : undefined
  })
);
