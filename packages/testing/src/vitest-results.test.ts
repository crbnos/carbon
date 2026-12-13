// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { renderResultsTable } from "./results-table";
import { integrationReport, type VitestJson } from "./vitest-results";

const root = "/repo/tests";
const file = `${root}/integration/invoicing/overdue.test.ts`;
const vitest: VitestJson = {
  startTime: 1_000,
  testResults: [
    {
      name: file,
      endTime: 13_000,
      assertionResults: [
        {
          ancestorTitles: ["an overdue invoice"],
          title: "is overdue by the company's day",
          status: "failed",
          duration: 412.6,
          failureMessages: [
            `AssertionError: expected '2026-12-02' to be '2026-12-03'\n    at helper (/repo/tests/helpers/day.ts:4:9)\n    at ${file}:31:22`
          ]
        },
        {
          ancestorTitles: ["an overdue invoice"],
          title: "is not overdue the day it is due",
          status: "passed",
          duration: 80
        },
        {
          ancestorTitles: [],
          title: "a test that was skipped",
          status: "skipped"
        }
      ]
    }
  ]
};

describe("integrationReport", () => {
  it("names a Vitest test by its file under tests/, and leaves a skipped one out", () => {
    const { run } = integrationReport(vitest, [], root);
    expect(run.results.map((result) => [result.file, result.status])).toEqual([
      ["integration/invoicing/overdue.test.ts", "failed"],
      ["integration/invoicing/overdue.test.ts", "passed"]
    ]);
    expect(run.durationMs).toBe(12_000);
  });

  it("gives a failure its first line, and its place in its own file", () => {
    const [failed] = integrationReport(vitest, [], root).run.results;
    expect(failed?.attempts[0]?.error).toEqual({
      message: "AssertionError: expected '2026-12-02' to be '2026-12-03'",
      source: { file: "integration/invoicing/overdue.test.ts", line: 31 }
    });
  });

  it("makes each SQL file a file with one test, failed by psql's last line", () => {
    const { run } = integrationReport(
      undefined,
      [
        { file: "a.test.sql", passed: true, ms: 300, output: "" },
        {
          file: "b.test.sql",
          passed: false,
          ms: 200,
          output: "NOTICE: x\npsql:b.test.sql:9: ERROR:  expected 1, got 2\n\n"
        }
      ],
      root
    );
    expect(run.durationMs).toBe(500);
    expect(run.results[1]).toMatchObject({
      status: "failed",
      file: "integration/sql/b.test.sql",
      attempts: [
        { error: { message: "psql:b.test.sql:9: ERROR:  expected 1, got 2" } }
      ]
    });
  });

  it("is laid out as the browser tests' report, under its own name", () => {
    const report = renderResultsTable(integrationReport(vitest, [], root), {
      suite: "Integration tests",
      sourceUrl: (path, line) => `https://example.test/${path}#L${line}`
    });
    expect(report).toContain("### 🔴 Integration tests: 1 failed");
    expect(report).toContain("      Tests  1 failed | 1 passed (2)");
    expect(report).toContain(
      "> [integration/invoicing/overdue.test.ts:31](https://example.test/integration/invoicing/overdue.test.ts#L31)"
    );
    expect(report).toContain("   × is overdue by the company's day 413ms");
  });

  it("fails a file that failed before its tests ran, with the first line of why", () => {
    const broken = `${root}/integration/sales/order.test.ts`;
    const { run } = integrationReport(
      {
        startTime: 0,
        testResults: [
          {
            name: broken,
            endTime: 10,
            status: "failed",
            message:
              "SyntaxError: The requested module './x' does not provide an export named 'y'\n    at load",
            assertionResults: []
          }
        ]
      },
      [],
      root
    );
    expect(run.results).toEqual([
      {
        status: "failed",
        file: "integration/sales/order.test.ts",
        titlePath: ["the file did not run"],
        attempts: [
          {
            durationMs: 0,
            error: {
              message:
                "SyntaxError: The requested module './x' does not provide an export named 'y'"
            }
          }
        ]
      }
    ]);
    expect(renderResultsTable({ run })).toContain("🔴 Browser tests: 1 failed");
  });
});
