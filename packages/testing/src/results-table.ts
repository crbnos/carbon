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
  /** What the headline calls the run; `Browser tests` when left out. */
  suite?: string;
  /** Whether every file and its tests are listed under the summary. A
   *  comment on a pull request has the summary alone: the list is on the
   *  run's page. */
  list?: boolean;
}

/** `1m 05s`, `42s`, `180ms`. */
function duration(ms: number) {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes === 0
    ? `${seconds}s`
    : `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
}

const flat = (text: string, limit: number) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
};

/** Text a test wrote, as markdown: it is posted by a job that may write to
 *  the pull request, so it cannot add markup, a row or a mention. */
function cell(text: string, limit = 140) {
  return flat(text, limit)
    .replace(/[\\`*_[\]<>|~#]/g, (character) => `\\${character}`)
    .replace(/@/g, "@​");
}

/** The same text inside a code block, which it cannot close. */
const code = (text: string, limit = 140) =>
  flat(text, limit).replaceAll("`", "'");

type Outcome = "failed" | "flaky" | "passed";

/** A test of the run, once: a run split over machines has the setup test in
 *  every shard, and its worst result and longest time are the test's. */
interface Test {
  file: string;
  title: string;
  outcome: Outcome;
  ms: number;
  result: Result;
}

// Whatever did not pass has failed: a test that timed out or was cut short
// has its own status, and a run with one is not green.
const outcomeOf = (result: Result): Outcome =>
  result.status === "passed" || result.status === "flaky"
    ? result.status
    : "failed";

const WORST: Outcome[] = ["passed", "flaky", "failed"];

function testsOf(results: readonly Result[]): Test[] {
  const tests = new Map<string, Test>();
  for (const result of results) {
    if (result.status === "skipped") continue;
    const title = result.titlePath.at(-1) ?? result.file;
    const key = `${result.file}\0${result.titlePath.join("\0")}`;
    const ms = result.attempts.reduce(
      (total, attempt) => total + attempt.durationMs,
      0
    );
    const outcome = outcomeOf(result);
    const seen = tests.get(key);
    if (!seen) {
      tests.set(key, { file: result.file, title, outcome, ms, result });
    } else if (WORST.indexOf(outcome) > WORST.indexOf(seen.outcome)) {
      tests.set(key, { ...seen, outcome, ms: Math.max(ms, seen.ms), result });
    } else {
      seen.ms = Math.max(ms, seen.ms);
    }
  }
  return [...tests.values()];
}

/** `1 failed | 2 flaky | 36 passed (39)`, as Vitest counts. */
function counts(outcomes: readonly Outcome[]) {
  const parts = (["failed", "flaky", "passed"] as const)
    .map((outcome) => {
      const count = outcomes.filter((each) => each === outcome).length;
      return count > 0 ? `${count} ${outcome}` : "";
    })
    .filter(Boolean);
  return `${parts.join(" | ") || "none"} (${outcomes.length})`;
}

const MARKS: Record<Outcome, string> = { failed: "×", flaky: "~", passed: "✓" };

/** Why the last attempt failed, and the line of the suite it failed at. */
function causeOf(result: Result, options: ResultsTableOptions) {
  const error = result.attempts.at(-1)?.error;
  if (!error) return [`> ${cell(result.status)}`];
  // `record.action: what went wrong`: the first clause says it.
  const lines = [
    `> ${cell(error.message.split(/ within | failed$/)[0] ?? "", 300)}`
  ];
  const at = error.source;
  if (at) {
    const place = `${at.file}:${at.line}`;
    const link = options.sourceUrl?.(at.file, at.line);
    lines.push(`> ${link ? `[${place}](${link})` : `\`${place}\``}`);
  }
  return lines;
}

/**
 * A run as one report for a pull request, laid out as Vitest's: the counts of
 * files and tests and the time, each test that failed with why and where, and
 * every file with its tests folded under them. A run split over machines is
 * one run here. The built-in `markdown` reporter writes the long form.
 */
export function renderResultsTable(
  report: TableReport,
  options: ResultsTableOptions = {}
) {
  const tests = testsOf(report.run.results);
  const files = new Map<string, Test[]>();
  for (const test of tests) {
    files.set(test.file, [...(files.get(test.file) ?? []), test]);
  }
  const worst = (of: readonly Test[]) =>
    WORST.findLast((outcome) => of.some((test) => test.outcome === outcome)) ??
    "passed";
  const run = worst(tests);
  const suite = options.suite ?? "Browser tests";
  const headline = {
    failed: `🔴 ${suite}: ${tests.filter((test) => test.outcome === "failed").length} failed`,
    flaky: `🟡 ${suite} passed, some on a second try`,
    passed: `🟢 ${suite} passed`
  }[run];

  const lines = [
    `### ${headline}`,
    "",
    "```text",
    ` Test Files  ${counts([...files.values()].map(worst))}`,
    `      Tests  ${counts(tests.map((test) => test.outcome))}`,
    `   Duration  ${duration(report.run.durationMs ?? 0)}`,
    "```"
  ];

  const notPassed = tests.filter((test) => test.outcome !== "passed");
  for (const test of notPassed.slice(0, 20)) {
    lines.push(
      "",
      `**${MARKS[test.outcome]} ${cell(test.file)} › ${cell(test.title)}** · ${duration(test.ms)}`,
      ...causeOf(test.result, options)
    );
  }

  if (notPassed.length > 20) {
    lines.push("", `…and ${notPassed.length - 20} more that did not pass.`);
  }
  if (options.list === false) return `${lines.join("\n")}\n`;

  lines.push(
    "",
    `<details><summary>All ${tests.length} tests in ${files.size} files</summary>`,
    "",
    "```text"
  );
  const order = (of: readonly Test[]) => -WORST.indexOf(worst(of));
  for (const [file, of] of [...files].toSorted(
    ([, a], [, b]) => order(a) - order(b)
  )) {
    const bad = of.filter((test) => test.outcome === "failed").length;
    const total = of.reduce((ms, test) => ms + test.ms, 0);
    lines.push(
      ` ${bad > 0 ? "❯" : MARKS[worst(of)]} ${code(file)} (${of.length} ${of.length === 1 ? "test" : "tests"}${bad > 0 ? ` | ${bad} failed` : ""}) ${duration(total)}`
    );
    for (const test of of) {
      lines.push(
        `   ${MARKS[test.outcome]} ${code(test.title)} ${duration(test.ms)}`
      );
    }
  }
  lines.push("```", "", "</details>");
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
