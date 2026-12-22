// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { mkdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestError
} from "@playwright/test/reporter";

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
    /** What the attempt left, each in a directory of its test's own. */
    artifacts?: readonly { path: string }[];
  }[];
}

/** A run's report, as the reporter below writes it to `report.json`. */
export interface TableReport {
  run: {
    /** Playwright's for the whole run: "timedout" and "interrupted" ended it
     *  early, and "failed" with no test failed failed outside the tests (the
     *  apps did not start). */
    status?: string;
    /** Machines of the run that sent no report. */
    missing?: number;
    durationMs?: number;
    summary: {
      passed: number;
      failed?: number;
      flaky?: number;
      skipped?: number;
      /** Cut short when the run was stopped. */
      interrupted?: number;
    };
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
 * one run here.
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

  const why = unfinished(report.run, tests);
  const lines = [
    `### ${why && run !== "failed" ? `🔴 ${suite} did not finish` : headline}`,
    ...(why ? ["", `> ${why}`] : []),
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

/** Why a run did not finish, from its status and its machines; empty when it
 *  did, whatever its tests did. */
function unfinished(run: TableReport["run"], tests: readonly Test[]) {
  const reasons = [
    run.status === "timedout"
      ? "The run timed out."
      : run.status === "interrupted"
        ? "The run was stopped."
        : run.status === "failed" &&
            !tests.some((test) => test.outcome === "failed")
          ? "The run failed outside its tests."
          : "",
    run.missing
      ? `${run.missing} of its machines sent no report: their tests are not counted.`
      : ""
  ];
  return reasons.filter(Boolean).join(" ");
}

/**
 * The reports of a run split over machines (`playwright test --shard`), as one: every
 * result, the counts added, and the time of the slowest, which is how long
 * the run took.
 */
export function mergeReports(
  reports: readonly TableReport[],
  /** How many machines the run had; those with no report are counted. */
  machines = reports.length
): TableReport {
  const runs = reports.map((report) => report.run);
  const missing = Math.max(0, machines - reports.length);
  return {
    run: {
      status: runs.find((run) => run.status && run.status !== "passed")?.status,
      ...(missing > 0 ? { missing } : {}),
      durationMs: Math.max(0, ...runs.map((run) => run.durationMs ?? 0)),
      summary: {
        passed: runs.reduce((total, run) => total + run.summary.passed, 0)
      },
      results: runs.flatMap((run) => run.results)
    }
  };
}

/**
 * The time a machine spent on each test file in `run` (every try of each of
 * its tests), moved halfway from the file's `earlier` time, so one slow or
 * fast run does not swing the deal; `earlier` stands for the files the run
 * left out. The times `crbn test` deals the next run's files to machines by.
 * In ms, by file.
 */
export function fileTimes(
  run: TableReport,
  earlier: Readonly<Record<string, number>> = {}
): Record<string, number> {
  const ran: Record<string, number> = {};
  for (const result of run.run.results) {
    const spent = result.attempts.reduce(
      (sum, attempt) => sum + attempt.durationMs,
      0
    );
    ran[result.file] = (ran[result.file] ?? 0) + Math.round(spent);
  }
  const times: Record<string, number> = { ...earlier };
  for (const [file, spent] of Object.entries(ran)) {
    const before = earlier[file];
    times[file] =
      before === undefined ? spent : Math.round((before + spent) / 2);
  }
  return Object.fromEntries(
    Object.keys(times)
      .toSorted()
      .map((file) => [file, times[file]!])
  );
}

const OUTCOMES = {
  expected: "passed",
  unexpected: "failed",
  flaky: "flaky",
  skipped: "skipped"
} as const;

/**
 * A Playwright reporter: writes the run as `report.json`, which
 * `merge-results.ts` joins across machines, and the table as `results.md`.
 * `sourceRoot` is where the suite's files can be read at the commit tested.
 */
export default class ResultsTable implements Reporter {
  private root = "";
  private suite: Suite | undefined;
  // A plain field, not a parameter property: CI runs this file with Node's
  // type stripping, which refuses one.
  private readonly options: { outputDir: string; sourceRoot?: string };

  constructor(options: { outputDir: string; sourceRoot?: string }) {
    this.options = options;
  }

  onBegin(config: FullConfig, suite: Suite) {
    this.root = config.rootDir;
    this.suite = suite;
  }

  async onEnd(result: FullResult) {
    const results = (this.suite?.allTests() ?? []).map((test) => {
      const outputDir = test.parent.project()?.outputDir ?? this.root;
      return {
        status:
          test.results.at(-1)?.status === "interrupted"
            ? "interrupted"
            : OUTCOMES[test.outcome()],
        file: relative(this.root, test.location.file),
        // Past the root, project and file suites: the describes and the title.
        titlePath: test.titlePath().slice(3),
        attempts: test.results.map((attempt) => ({
          durationMs: attempt.duration,
          ...(attempt.error ? { error: this.errorOf(attempt.error) } : {}),
          artifacts: attempt.attachments.flatMap(({ path }) =>
            path ? [{ path: relative(outputDir, path) }] : []
          )
        }))
      };
    });
    const count = (status: string) =>
      results.filter((each) => each.status === status).length;
    const report: TableReport = {
      run: {
        status: result.status,
        durationMs: result.duration,
        summary: {
          passed: count("passed"),
          failed: count("failed"),
          flaky: count("flaky"),
          skipped: count("skipped"),
          interrupted: count("interrupted")
        },
        results
      }
    };
    const { outputDir, sourceRoot } = this.options;
    await mkdir(outputDir, { recursive: true });
    await Promise.all([
      writeFile(join(outputDir, "report.json"), JSON.stringify(report)),
      writeFile(
        join(outputDir, "results.md"),
        renderResultsTable(report, {
          sourceUrl: sourceRoot
            ? (file, line) => `${sourceRoot}/${file}#L${line}`
            : undefined
        })
      )
    ]);
  }

  /** The error's first line of the suite's own files: a failure inside
   *  `ui` points at the record or test that called it. */
  private errorOf(error: TestError) {
    const message = stripVTControlCharacters(error.message ?? "");
    const prefix = `${this.root}/`;
    const at = (error.stack ?? "")
      .split("\n")
      .map((line) => line.match(/\(?(\/[^():]+):(\d+):\d+\)?$/))
      .find((match) => match?.[1]?.startsWith(prefix));
    return at?.[1]
      ? {
          message,
          source: { file: at[1].slice(prefix.length), line: Number(at[2]) }
        }
      : { message };
  }
}
