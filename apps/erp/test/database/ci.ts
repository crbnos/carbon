// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What the Database tests workflow runs, from apps/erp:
//   node test/database/ci.ts choose   which test files the change affects
//   node test/database/ci.ts run      those files, held to having run
// `choose` hands SELECTED (how many) and CHANGED (the vitest argument) to the
// job's next steps: with none selected, no database is built.

import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, matchesGlob, resolve } from "node:path";

type Selection = {
  event: string;
  total: number;
  selected: number;
  /** The changed files that `forceRerunTriggers` names. */
  triggers: string[];
};

/** What the log says about the choice, and why. */
export function selectionMessage({
  event,
  total,
  selected,
  triggers
}: Selection): string {
  if (event !== "pull_request") {
    return `The whole suite, ${total} test files: a ${event} run`;
  }
  if (selected === 0) return "No database test is affected by this change";
  if (selected < total) {
    return `${selected} of ${total} database test files are affected by this change`;
  }
  if (triggers.length === 0) {
    return `The whole suite, ${total} test files: every one imports a changed file`;
  }
  const more = triggers.length > 5 ? ` and ${triggers.length - 5} more` : "";
  return `The whole suite, ${total} test files: every database test depends on ${triggers.slice(0, 5).join(", ")}${more}`;
}

type Report = { numPassedTests: number; numPendingTests: number };

/** Why a run that vitest passed tested nothing, or null. A test that finds no
 *  database or PostgREST skips, and a run whose tests skipped passes. */
export function reportProblem(report: Report): string | null {
  const { numPassedTests: passed, numPendingTests: skipped } = report;
  return passed === 0 || skipped > passed / 10
    ? "The database tests skipped: they found no database or PostgREST"
    : null;
}

const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 26 }).trim();

const report = () =>
  join(mkdtempSync(join(tmpdir(), "vitest-")), "report.json");
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));

function list(...args: string[]): number {
  const path = report();
  execFileSync(
    "pnpm",
    [
      "exec",
      "vitest",
      "list",
      "--filesOnly",
      "test/database",
      ...args,
      `--json=${path}`
    ],
    { stdio: ["ignore", "ignore", "inherit"] }
  );
  return json(path).length;
}

async function choose() {
  const event = process.env.GITHUB_EVENT_NAME ?? "pull_request";
  const total = list();
  const env: Record<string, string> = {};
  const selection: Selection = { event, total, selected: total, triggers: [] };
  if (event === "pull_request") {
    const [, base, merged] = git(
      "rev-list",
      "--parents",
      "-n",
      "1",
      "HEAD"
    ).split(" ");
    if (!base || !merged) {
      throw new Error(
        "HEAD is not the pull request's merge commit, so what it changed is unknown"
      );
    }
    env.CHANGED = `--changed=${base}`;
    selection.selected = list(env.CHANGED);
    const { default: config } = await import(resolve("vitest.config.ts"));
    const globs: string[] = config.test.forceRerunTriggers;
    selection.triggers = git("diff", "--name-only", base)
      .split("\n")
      .filter((file) =>
        globs.some((glob) => matchesGlob(resolve("../..", file), glob))
      );
  }
  env.SELECTED = String(selection.selected);
  console.log(selectionMessage(selection));
  if (process.env.GITHUB_ENV) {
    const lines = Object.entries(env).map(
      ([name, value]) => `${name}=${value}\n`
    );
    appendFileSync(process.env.GITHUB_ENV, lines.join(""));
  }
}

function run() {
  const path = report();
  const args = process.env.CHANGED ? [process.env.CHANGED] : [];
  const { status } = spawnSync(
    "pnpm",
    [
      "exec",
      "vitest",
      "run",
      "test/database",
      ...args,
      "--reporter=default",
      "--reporter=json",
      `--outputFile=${path}`
    ],
    { stdio: "inherit" }
  );
  if (status !== 0) process.exit(status ?? 1);
  const result: Report & { testResults: unknown[] } = json(path);
  console.log(
    `${result.testResults.length} files: ${result.numPassedTests} passed, ${result.numPendingTests} skipped`
  );
  const problem = reportProblem(result);
  if (problem) throw new Error(problem);
}

if (import.meta.filename === process.argv[1]) {
  const commands: Record<string, () => unknown> = { choose, run };
  const command = commands[process.argv[2] ?? ""];
  if (!command) throw new Error("Usage: node test/database/ci.ts choose|run");
  try {
    await command();
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
