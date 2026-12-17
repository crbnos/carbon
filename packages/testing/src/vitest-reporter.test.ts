// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Writable } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import type {
  FullConfig,
  FullResult,
  Suite,
  TestCase,
  TestError,
  TestResult
} from "@playwright/test/reporter";
import { describe, expect, it } from "vitest";
import VitestReporter from "./vitest-reporter";

// Playwright's root, as tests/e2e is: Vitest's is the folder above it.
const ROOT = `${import.meta.dirname}/e2e`;
// A try's start, past the epoch: Vitest reads a start of 0 as none.
const STARTED = 1_765_000_000_000;

type Try = {
  status: "passed" | "failed" | "skipped";
  ms: number;
  at?: number;
  error?: TestError;
  stdout?: string;
};

/** A Playwright test, with the tries it will make. */
function fakeTest(title: string, tries: Try[], line = 3) {
  const results: TestResult[] = [];
  return {
    type: "test",
    title,
    location: { file: "", line, column: 3 },
    retries: tries.length - 1,
    timeout: 240_000,
    results,
    tries,
    outcome() {
      const statuses = results.map((result) => result.status);
      if (statuses.every((status) => status === "skipped")) return "skipped";
      if (statuses.at(-1) !== "passed") return "unexpected";
      return statuses.length > 1 ? "flaky" : "expected";
    }
  } as unknown as TestCase & { tries: Try[] };
}

type Entry = ReturnType<typeof fakeTest> | Suite;

/** A Playwright suite: a file (with `path`) or a describe. */
function fakeSuite(title: string, entries: Entry[], path?: string): Suite {
  const suite = {
    type: path ? "file" : "describe",
    title,
    location: path
      ? { file: `${ROOT}/${path}`, line: 0, column: 0 }
      : undefined,
    entries: () => entries,
    suites: entries.filter((entry) => entry.type !== "test"),
    allTests: (): TestCase[] =>
      entries.flatMap((entry) =>
        entry.type === "test"
          ? [entry as TestCase]
          : (entry as Suite).allTests()
      )
  } as unknown as Suite;
  if (path) {
    for (const test of suite.allTests()) {
      (test.location as { file: string }).file = `${ROOT}/${path}`;
    }
  }
  return suite;
}

/** The run of `files` in order of their tests; what Vitest printed. */
async function run(files: Suite[], slowTestThreshold?: number) {
  const printed: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      printed.push(String(chunk));
      callback();
    }
  });
  const reporter = new VitestReporter({
    stdout: stream,
    stderr: stream,
    slowTestThreshold
  });
  reporter.onBegin(
    { rootDir: ROOT } as FullConfig,
    { suites: [{ suites: files }] } as unknown as Suite
  );
  for (const test of files.flatMap((file) => file.allTests())) {
    const { tries } = test as TestCase & { tries: Try[] };
    tries.forEach((attempt, retry) => {
      const result = {
        status: attempt.status,
        duration: attempt.ms,
        retry,
        startTime: new Date(STARTED + (attempt.at ?? 0)),
        errors: attempt.error ? [attempt.error] : []
      } as unknown as TestResult;
      test.results.push(result);
      reporter.onTestBegin(test, result);
      if (attempt.stdout) reporter.onStdOut(attempt.stdout, test);
      reporter.onTestEnd(test, result);
    });
  }
  await reporter.onEnd({ status: "passed" } as FullResult);
  return stripVTControlCharacters(printed.join(""));
}

describe("VitestReporter", () => {
  it("has Vitest print Playwright's files, a failed test's output and error, and the counts", async () => {
    const text = await run([
      fakeSuite(
        "inventory/receipt.e2e.ts",
        [
          fakeSuite("inventory.receipt", [
            fakeTest("a receipt posts its lines", [
              { status: "passed", ms: 4120 }
            ]),
            fakeTest("a serial file reaches box 1,100", [
              {
                status: "failed",
                ms: 31_305,
                stdout: "clicked Post\n",
                error: {
                  message: "Error: expect(locator).toBeVisible() failed",
                  stack: `Error: expect(locator).toBeVisible() failed\n    at ${ROOT}/inventory/receipt.e2e.ts:11:5`,
                  snippet: "> 11 |     await expect(posted).toBeVisible();"
                }
              }
            ])
          ])
        ],
        "inventory/receipt.e2e.ts"
      ),
      fakeSuite(
        "sales/customer.e2e.ts",
        [
          fakeTest("a new customer is saved as entered", [
            { status: "passed", ms: 3429 }
          ])
        ],
        "sales/customer.e2e.ts"
      )
    ]);
    // Under the e2e project's badge, ` e2e ` in colour and `|e2e|` without,
    // from the tests folder, as the integration run's files are.
    const badge = "(?:\\|e2e\\|| e2e )";
    expect(text).toMatch(
      new RegExp(
        ` ❯ ${badge} e2e/inventory/receipt\\.e2e\\.ts \\(2 tests \\| 1 failed\\)`
      )
    );
    expect(text).toContain("× a serial file reaches box 1,100");
    expect(text).toContain("stdout | e2e/inventory/receipt.e2e.ts");
    expect(text).toContain("clicked Post");
    expect(text).toMatch(
      new RegExp(` ✓ ${badge} e2e/sales/customer\\.e2e\\.ts \\(1 test\\)`)
    );
    expect(text).toContain("Failed Tests 1");
    expect(text).toMatch(
      new RegExp(
        ` FAIL  +${badge} *e2e/inventory/receipt\\.e2e\\.ts:3 > inventory\\.receipt > a serial file reaches box 1,100`
      )
    );
    expect(text).toContain("Error: expect(locator).toBeVisible() failed");
    expect(text).toContain("> 11 |     await expect(posted).toBeVisible();");
    expect(text).toContain(" Test Files  1 failed | 1 passed (2)");
    expect(text).toContain("      Tests  1 failed | 2 passed (3)");
  });

  it("counts a test that passed on its retry as passed, and says it was retried", async () => {
    // Slow, so that Vitest lists it under its file without a terminal.
    const text = await run(
      [
        fakeSuite(
          "a.e2e.ts",
          [
            fakeTest("flaky", [
              { status: "failed", ms: 1000, at: 0 },
              { status: "passed", ms: 1200, at: 1000 }
            ])
          ],
          "a.e2e.ts"
        )
      ],
      2000
    );
    // In seconds, the test's and its file's, as a browser test takes.
    expect(text).toMatch(/✓ flaky 2\.20s \(retry x1\)/);
    expect(text).toMatch(/a\.e2e\.ts \(1 test\) 2\.20s/);
    expect(text).toContain("      Tests  1 passed (1)");
    expect(text).not.toContain("Failed Tests");
  });

  it("counts a skipped test as skipped", async () => {
    const text = await run([
      fakeSuite(
        "a.e2e.ts",
        [fakeTest("not here", [{ status: "skipped", ms: 0 }])],
        "a.e2e.ts"
      )
    ]);
    expect(text).toContain("      Tests  1 skipped (1)");
  });
});
