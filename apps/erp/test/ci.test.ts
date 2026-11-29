// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, test } from "vitest";
import { reportProblem, selectionMessage } from "./database/ci";

const pullRequest = {
  event: "pull_request",
  total: 391,
  selected: 391,
  triggers: [] as string[]
};

describe("selectionMessage", () => {
  test.for([
    [{ event: "schedule" }, "The whole suite, 391 test files: a schedule run"],
    [{ selected: 0 }, "No database test is affected by this change"],
    [
      { selected: 3 },
      "3 of 391 database test files are affected by this change"
    ],
    [{}, "The whole suite, 391 test files: every one imports a changed file"],
    [
      { triggers: ["pnpm-lock.yaml"] },
      "The whole suite, 391 test files: every database test depends on pnpm-lock.yaml"
    ],
    [
      { triggers: ["a", "b", "c", "d", "e", "f", "g"] },
      "The whole suite, 391 test files: every database test depends on a, b, c, d, e and 2 more"
    ]
  ] as const)("%j", ([change, message]) => {
    expect(
      selectionMessage({
        ...pullRequest,
        ...change,
        triggers: "triggers" in change ? [...change.triggers] : []
      })
    ).toBe(message);
  });
});

test("a run whose tests skipped is a failure, and one with a few skips is not", () => {
  const run = (numPassedTests: number, numPendingTests: number) =>
    reportProblem({ numPassedTests, numPendingTests });
  expect(run(2701, 0)).toBeNull();
  expect(run(2701, 270)).toBeNull();
  expect(run(2701, 271)).toMatch(/skipped/);
  expect(run(0, 0)).toMatch(/skipped/);
  expect(run(305, 2396)).toMatch(/skipped/);
});
