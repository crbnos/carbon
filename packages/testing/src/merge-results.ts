// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// node merge-results.ts [--summary] [--machines <n>] <report.json>...
// Prints the one report of a run split over machines; with --summary, its
// counts and failures alone, for a comment. With --machines, says how many
// of them sent no report. CI runs it with Node alone, before anything is
// installed.

import { readFileSync } from "node:fs";
import { mergeReports, renderResultsTable } from "./results-table.ts";

const sourceRoot = process.env.CARBON_TEST_SOURCE_URL;
const args = process.argv.slice(2);
const summary = args.includes("--summary");
const at = args.indexOf("--machines");
const machines = at >= 0 ? Number(args[at + 1]) : undefined;
const reports = args
  .filter(
    (argument, index) =>
      argument !== "--summary" && (at < 0 || (index !== at && index !== at + 1))
  )
  .map((path) => JSON.parse(readFileSync(path, "utf8")));
process.stdout.write(
  renderResultsTable(mergeReports(reports, machines), {
    list: !summary,
    sourceUrl: sourceRoot
      ? (file, line) => `${sourceRoot}/${file}#L${line}`
      : undefined
  })
);
