// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  e2eDetail,
  integrationDetail,
  renderSummary,
  type SuiteResult
} from "./test-summary.js";

// biome-ignore lint/suspicious/noControlCharactersInRegex: the colours' escape
const plain = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, "");

describe("renderSummary", () => {
  const unit: SuiteResult = {
    name: "unit",
    passed: true,
    ms: 212_000,
    failures: []
  };
  const e2e: SuiteResult = {
    name: "e2e",
    passed: false,
    ms: 318_600,
    counts: "33 passed, 4 failed",
    failures: [
      {
        test: "items/part.e2e.ts › a second part with the same ID is not saved",
        why: "part.create: no part was made: the page is /x/part/new",
        open: "tests/e2e/.e2e/results/part-items/error-context.md"
      }
    ]
  };

  it("gives each suite a line: how it ended, its time and its counts", () => {
    expect(
      plain(renderSummary([unit, e2e]))
        .split("\n")
        .slice(0, 2)
    ).toEqual([
      "unit  ✓ passed   3m 32s",
      "e2e   ✗ failed   5m 19s  33 passed, 4 failed"
    ]);
  });

  it("names each failed test under the lines, with why and the file to open", () => {
    expect(
      plain(renderSummary([unit, e2e]))
        .split("\n")
        .slice(2)
    ).toEqual([
      "",
      "e2e: what failed",
      "  × items/part.e2e.ts › a second part with the same ID is not saved",
      "    part.create: no part was made: the page is /x/part/new",
      "    tests/e2e/.e2e/results/part-items/error-context.md"
    ]);
  });

  it("names ten failures of a suite and counts the rest", () => {
    const many = Array.from({ length: 13 }, (_, index) => ({
      test: `a.e2e.ts › test ${index}`,
      why: "x"
    }));
    const text = plain(renderSummary([{ ...e2e, failures: many }]));
    expect(text.match(/× /g)).toHaveLength(10);
    expect(text).toContain("…and 3 more");
  });
});

describe("e2eDetail", () => {
  it("takes the counts, and a failed test's reason and trace, from the runner's report", () => {
    expect(
      e2eDetail({
        run: {
          summary: {
            passed: 33,
            failed: 1,
            flaky: 0,
            skipped: 2,
            interrupted: 3
          },
          results: [
            {
              status: "passed",
              file: "a.e2e.ts",
              titlePath: ["a"],
              attempts: []
            },
            {
              status: "failed",
              file: "items/part.e2e.ts",
              titlePath: ["items.part", "a new part is saved"],
              attempts: [
                {
                  error: { message: "part.create: no part was made\n  at x" },
                  artifacts: [{ path: "part-items-1/trace.zip" }]
                }
              ]
            }
          ]
        }
      })
    ).toEqual({
      counts: "33 passed, 1 failed, 3 interrupted, 2 skipped",
      failures: [
        {
          test: "items/part.e2e.ts › a new part is saved",
          why: "part.create: no part was made",
          open: "tests/e2e/.e2e/results/part-items-1/error-context.md"
        }
      ]
    });
  });
});

describe("integrationDetail", () => {
  it("counts Vitest's tests and the SQL files, and names what failed in each", () => {
    expect(
      integrationDetail(
        {
          numTotalTests: 2,
          numFailedTests: 1,
          testResults: [
            {
              name: "/repo/tests/integration/a.test.ts",
              assertionResults: [
                { title: "passes", status: "passed" },
                {
                  title: "is overdue",
                  status: "failed",
                  failureMessages: ["AssertionError: expected 1 to be 2\n at y"]
                }
              ]
            }
          ]
        },
        [
          { file: "a.test.sql", passed: true, output: "" },
          { file: "b.test.sql", passed: false, output: "NOTICE\nERROR: no\n" }
        ],
        "/repo"
      )
    ).toEqual({
      counts: "2 tests in 1 file, 1 failed, 2 SQL files, 1 failed",
      failures: [
        {
          test: "tests/integration/a.test.ts › is overdue",
          why: "AssertionError: expected 1 to be 2",
          open: "tests/integration/a.test.ts"
        },
        {
          test: "tests/integration/sql/b.test.sql",
          why: "ERROR: no",
          open: "tests/integration/sql/b.test.sql"
        }
      ]
    });
  });
});
