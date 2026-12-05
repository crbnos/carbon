// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TableReport, TableResult } from "./results-table.ts";

/** What this reads of Vitest's `json` reporter. */
export interface VitestJson {
  startTime: number;
  testResults: readonly {
    name: string;
    endTime: number;
    /** "failed" too for a file that failed before its tests ran: an import
     *  that throws, a hook that fails. Its `message` says why. */
    status?: string;
    message?: string;
    assertionResults: readonly {
      ancestorTitles: readonly string[];
      title: string;
      status: string;
      duration?: number | null;
      failureMessages?: readonly string[] | null;
    }[];
  }[];
}

/** One SQL test file's run: psql's exit, its time, and what it printed. */
export interface SqlResult {
  file: string;
  passed: boolean;
  ms: number;
  output: string;
}

const lastLine = (text: string) =>
  text
    .trim()
    .split("\n")
    .findLast((line) => line.trim() !== "") ?? "";

/**
 * An integration run as the report `renderResultsTable` lays out: Vitest's
 * tests by their file under `tests/`, then each SQL file as a file with one
 * test. A failure's place is the first line of its stack inside its own file.
 */
export function integrationReport(
  vitest: VitestJson | undefined,
  sql: readonly SqlResult[],
  testsRoot: string
): TableReport {
  const root = testsRoot.endsWith("/") ? testsRoot : `${testsRoot}/`;
  const results: TableResult[] = [];
  let ended = vitest?.startTime ?? 0;
  for (const file of vitest?.testResults ?? []) {
    ended = Math.max(ended, file.endTime);
    const path = file.name.startsWith(root)
      ? file.name.slice(root.length)
      : file.name;
    // A file that failed with none of its tests failing never ran them:
    // one result says so, or the report would read green.
    if (
      file.status === "failed" &&
      !file.assertionResults.some((test) => test.status === "failed")
    ) {
      results.push({
        status: "failed",
        file: path,
        titlePath: ["the file did not run"],
        attempts: [
          {
            durationMs: 0,
            error: {
              message:
                (file.message ?? "").trim().split("\n")[0] || "failed to run"
            }
          }
        ]
      });
    }
    for (const test of file.assertionResults) {
      if (test.status !== "passed" && test.status !== "failed") continue;
      const message = test.failureMessages?.[0];
      const at = message?.match(
        new RegExp(
          `${file.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:(\\d+):\\d+`
        )
      );
      results.push({
        status: test.status,
        file: path,
        titlePath: [...test.ancestorTitles, test.title],
        attempts: [
          {
            durationMs: test.duration ?? 0,
            ...(message === undefined
              ? {}
              : {
                  error: {
                    message: message.split("\n")[0] ?? "",
                    ...(at
                      ? { source: { file: path, line: Number(at[1]) } }
                      : {})
                  }
                })
          }
        ]
      });
    }
  }
  for (const file of sql) {
    results.push({
      status: file.passed ? "passed" : "failed",
      file: `integration/sql/${file.file}`,
      titlePath: [file.file],
      attempts: [
        {
          durationMs: file.ms,
          ...(file.passed ? {} : { error: { message: lastLine(file.output) } })
        }
      ]
    });
  }
  return {
    run: {
      durationMs:
        Math.max(0, ended - (vitest?.startTime ?? ended)) +
        sql.reduce((total, file) => total + file.ms, 0),
      summary: {
        passed: results.filter((result) => result.status === "passed").length
      },
      results
    }
  };
}
