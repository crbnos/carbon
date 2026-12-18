// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// node merge-results.ts [--summary] [--machines <n>] <report.json>...
// Prints the one report of a run split over machines; with --summary, its
// counts and failures alone, for a comment. With --machines, says how many
// of them sent no report. CI runs it with Node alone, before anything is
// installed.
//
// node merge-results.ts --times <earlier.json> <report.json>...
// Prints each test file's time in the run, over the earlier times of the
// files it left out (`fileTimes`), as JSON.

import { existsSync, readFileSync } from "node:fs";
import {
  fileTimes,
  mergeReports,
  renderResultsTable
} from "./results-table.ts";

const sourceRoot = process.env.CARBON_TEST_SOURCE_URL;
const args = process.argv.slice(2);
if (args[0] === "--times") {
  const earlier = args[1] && existsSync(args[1]) ? args[1] : undefined;
  const reports = args
    .slice(2)
    .map((path) => JSON.parse(readFileSync(path, "utf8")));
  process.stdout.write(
    `${JSON.stringify(
      fileTimes(
        mergeReports(reports),
        earlier ? JSON.parse(readFileSync(earlier, "utf8")) : {}
      ),
      null,
      1
    )}\n`
  );
  process.exit(0);
}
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
