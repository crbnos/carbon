// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import pc from "picocolors";

/** A test that did not pass, as the summary names it. */
export type Failure = {
  /** `items/part.e2e.ts › a second part with the same ID is not saved` */
  test: string;
  why: string;
  /** A file to open, from the repository's root. */
  open?: string;
};

/** How a suite ended: what the last lines of `crbn test` say of it. */
export type SuiteResult = {
  name: string;
  passed: boolean;
  ms: number;
  /** `33 passed, 4 failed`; absent when the suite reports no counts. */
  counts?: string;
  failures: Failure[];
};

/** What a suite's run gives beside whether it passed. */
export type SuiteDetail = Pick<SuiteResult, "counts" | "failures">;

/** `1m 05s`, `42s`. */
export function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes === 0
    ? `${seconds}s`
    : `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
}

const plural = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? "" : "s"}`;

const firstLine = (text: string) => text.trim().split("\n")[0] ?? "";

/** What the browser run's `report.json` says of it (`@carbon/testing`'s
 *  results-table reporter writes it). */
export function e2eDetail(report: {
  run: {
    summary: {
      passed: number;
      failed: number;
      flaky: number;
      skipped: number;
      /** Cut short when the run was stopped. */
      interrupted?: number;
    };
    results: readonly {
      status: string;
      file: string;
      titlePath: readonly string[];
      attempts: readonly {
        error?: { message: string };
        artifacts?: readonly { path: string }[];
      }[];
    }[];
  };
}): SuiteDetail {
  const { summary, results } = report.run;
  const counts = [
    `${summary.passed} passed`,
    summary.failed > 0 && `${summary.failed} failed`,
    (summary.interrupted ?? 0) > 0 && `${summary.interrupted} interrupted`,
    summary.flaky > 0 && `${summary.flaky} flaky`,
    summary.skipped > 0 && `${summary.skipped} skipped`
  ].filter(Boolean);
  const failures = results
    .filter(({ status }) => status !== "passed" && status !== "skipped")
    .map((result) => {
      const attempt = result.attempts.at(-1);
      // A test's files are in a directory of its own: its trace, and
      // Playwright's account of the failure with the page as it was.
      const dir = attempt?.artifacts?.[0]?.path.split("/")[0];
      return {
        test: `${result.file} › ${result.titlePath.at(-1) ?? ""}`,
        why: firstLine(attempt?.error?.message ?? result.status),
        ...(dir
          ? { open: `tests/e2e/.e2e/results/${dir}/error-context.md` }
          : {})
      };
    });
  return { counts: counts.join(", "), failures };
}

/** What Vitest's json report and the SQL tests say of an integration run. */
export function integrationDetail(
  vitest:
    | {
        numTotalTests: number;
        numFailedTests: number;
        numTotalTestSuites?: number;
        testResults: readonly {
          name: string;
          assertionResults: readonly {
            title: string;
            status: string;
            failureMessages?: readonly string[] | null;
          }[];
        }[];
      }
    | undefined,
  sql: readonly { file: string; passed: boolean; output: string }[],
  root: string
): SuiteDetail {
  const from = root.endsWith("/") ? root : `${root}/`;
  const failures: Failure[] = [];
  for (const file of vitest?.testResults ?? []) {
    const path = file.name.startsWith(from)
      ? file.name.slice(from.length)
      : file.name;
    for (const test of file.assertionResults) {
      if (test.status !== "failed") continue;
      failures.push({
        test: `${path} › ${test.title}`,
        why: firstLine(test.failureMessages?.[0] ?? "failed"),
        open: path
      });
    }
  }
  for (const file of sql) {
    if (file.passed) continue;
    const path = `tests/integration/sql/${file.file}`;
    failures.push({
      test: path,
      why: file.output.trim().split("\n").at(-1) ?? "failed",
      open: path
    });
  }
  const failedSql = sql.filter((file) => !file.passed).length;
  const counts = [
    vitest &&
      `${plural(vitest.numTotalTests, "test")} in ${plural(vitest.testResults.length, "file")}`,
    vitest && vitest.numFailedTests > 0 && `${vitest.numFailedTests} failed`,
    sql.length > 0 && plural(sql.length, "SQL file"),
    failedSql > 0 && `${failedSql} failed`
  ].filter(Boolean);
  return { counts: counts.join(", "), failures };
}

/** The most failures a suite lists in the summary; the rest are counted. */
const SHOWN = 10;

/**
 * The last lines of `crbn test`: a line for each suite with how it ended, its
 * time and its counts, then each test that failed with why and the file to
 * open. Each suite's own output, above it, has the rest.
 */
export function renderSummary(results: readonly SuiteResult[]): string {
  const name = Math.max(...results.map((result) => result.name.length));
  const lines = results.map((result) =>
    [
      result.name.padEnd(name),
      result.passed ? pc.green("✓ passed") : pc.red("✗ failed"),
      pc.dim(duration(result.ms).padStart(7)),
      result.counts ?? ""
    ]
      .join("  ")
      .trimEnd()
  );
  for (const result of results) {
    if (result.failures.length === 0) continue;
    lines.push("", pc.bold(`${result.name}: what failed`));
    for (const failure of result.failures.slice(0, SHOWN)) {
      lines.push(`  ${pc.red("×")} ${failure.test}`, `    ${failure.why}`);
      if (failure.open) lines.push(pc.dim(`    ${failure.open}`));
    }
    if (result.failures.length > SHOWN) {
      lines.push(pc.dim(`  …and ${result.failures.length - SHOWN} more`));
    }
  }
  return lines.join("\n");
}
