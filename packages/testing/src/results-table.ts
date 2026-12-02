// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { join } from "node:path";
import type { Reporter } from "e2e";

/** What the table reads of a test's result in the report. */
export interface TableResult {
  status: string;
  file: string;
  titlePath: readonly string[];
  attempts: readonly {
    durationMs: number;
    error?: {
      message: string;
      source?: { file: string; line: number };
    };
  }[];
}

/** What the table reads of a run's report (`Report` of e2e). */
export interface TableReport {
  run: {
    durationMs?: number;
    summary: { passed: number };
    results: readonly TableResult[];
  };
}
type Result = TableResult;

export interface ResultsTableOptions {
  /** A link to a source line of the suite, when the commit is known. */
  sourceUrl?: (file: string, line: number) => string;
}

const ICONS: Record<string, string> = {
  passed: "🟢",
  failed: "🔴",
  flaky: "🟡",
  interrupted: "⚪",
  skipped: "⚪"
};

/** `1m 05s`, `42s`. */
function duration(ms: number) {
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes === 0
    ? `${seconds}s`
    : `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** Text a test wrote, as one table cell: it is posted as markdown by a job
 *  that may write to the pull request, so it cannot add markup, a row or a
 *  mention. */
function cell(text: string, limit = 140) {
  const flat = text.replace(/\s+/g, " ").trim();
  const clipped = flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
  return clipped
    .replace(/[\\`*_[\]<>|~#]/g, (character) => `\\${character}`)
    .replace(/@/g, "@​");
}

const timeOf = (result: Result) =>
  result.attempts.reduce((total, attempt) => total + attempt.durationMs, 0);

/** The area and what the test says: `sales › a sold part is shipped…`. */
function nameOf(result: Result) {
  const area = result.file.split("/")[0] ?? "";
  const title = result.titlePath.at(-1) ?? result.file;
  return `**${cell(area)}** › ${cell(title)}`;
}

/** Why the last attempt failed, and the line of the suite it failed at. */
function causeOf(result: Result, options: ResultsTableOptions) {
  const error = result.attempts.at(-1)?.error;
  if (!error) return "";
  // `record.action: what went wrong`: the first clause is enough for a row.
  const cause = cell(error.message.split(/ within | failed$/)[0] ?? "", 110);
  const at = error.source;
  if (!at) return cause;
  const place = `${at.file.split("/").at(-1)}:${at.line}`;
  const link = options.sourceUrl?.(at.file, at.line);
  return `${cause}<br><sub>${link ? `[${place}](${link})` : `\`${place}\``}</sub>`;
}

/**
 * A run as one table for a pull request: a headline with the counts and the
 * time, a row for each test that failed with why, and the tests that passed
 * folded under it. The built-in `markdown` reporter writes the long form.
 */
export function renderResultsTable(
  report: TableReport,
  options: ResultsTableOptions = {}
) {
  const { run } = report;
  const ran = run.results.filter((result) => result.status !== "skipped");
  const failed = ran.filter((result) => result.status === "failed");
  const flaky = ran.filter((result) => result.status === "flaky");
  const rest = ran.filter(
    (result) => !failed.includes(result) && !flaky.includes(result)
  );

  const counts = [
    failed.length > 0 && `${failed.length} failed`,
    flaky.length > 0 && `${flaky.length} flaky`,
    `${run.summary.passed} passed`
  ].filter(Boolean);
  const lines = [
    `### ${failed.length > 0 ? "🔴" : "🟢"} Browser tests: ${counts.join(", ")} <sub>in ${duration(run.durationMs ?? 0)}</sub>`
  ];

  if (failed.length + flaky.length > 0) {
    lines.push("", "| | Test | Why | Time |", "|:-:|---|---|--:|");
    for (const result of [...failed, ...flaky]) {
      lines.push(
        `| ${ICONS[result.status]} | ${nameOf(result)} | ${causeOf(result, options)} | ${duration(timeOf(result))} |`
      );
    }
  }
  if (rest.length > 0) {
    lines.push(
      "",
      `<details><summary>${rest.every((result) => result.status === "passed") ? `${rest.length} passed` : `${rest.length} more`}</summary>`,
      "",
      "| | Test | Time |",
      "|:-:|---|--:|"
    );
    for (const result of rest) {
      lines.push(
        `| ${ICONS[result.status] ?? "⚪"} | ${nameOf(result)} | ${duration(timeOf(result))} |`
      );
    }
    lines.push("", "</details>");
  }
  return `${lines.join("\n")}\n`;
}

/**
 * The reports of a run split over machines (`e2e run --shard`), as one: every
 * result, the counts added, and the time of the slowest, which is how long
 * the run took.
 */
export function mergeReports(reports: readonly TableReport[]): TableReport {
  const runs = reports.map((report) => report.run);
  return {
    run: {
      durationMs: Math.max(0, ...runs.map((run) => run.durationMs ?? 0)),
      summary: {
        passed: runs.reduce((total, run) => total + run.summary.passed, 0)
      },
      results: runs.flatMap((run) => run.results)
    }
  };
}

/** Writes the table as `results.md` beside `report.json`. */
export function resultsTable(options: ResultsTableOptions = {}): Reporter {
  return {
    name: "results-table",
    reportFiles: (run) => [
      {
        path: join(run.outputDir, "results.md"),
        content: renderResultsTable(run.report, options),
        label: "Results table"
      }
    ]
  };
}
