// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  buildsApps,
  dealFiles,
  listedFiles,
  parseTimes,
  runnerArgs,
  takeShard
} from "./test.js";

// Playwright refuses an option it does not know, and CI passes this one.
describe("runnerArgs", () => {
  it("takes --changed-since and its ref out of Playwright's arguments", () => {
    expect(
      runnerArgs(["sales", "--changed-since", "abc123", "--shard", "1/4"])
    ).toEqual({ args: ["sales", "--shard", "1/4"], changedSince: "abc123" });
  });

  it("takes --also and its test files out, to run beside the change's", () => {
    expect(
      runnerArgs([
        "--changed-since",
        "abc123",
        "--also",
        "sales/quote.e2e.ts,purchasing/lease.e2e.ts",
        "--shard",
        "1/4"
      ])
    ).toEqual({
      args: ["--shard", "1/4"],
      changedSince: "abc123",
      also: ["sales/quote.e2e.ts", "purchasing/lease.e2e.ts"]
    });
  });

  it("refuses --also with no test files", () => {
    expect(() => runnerArgs(["--also", "--retries", "0"])).toThrow(
      "--also takes test files of tests/e2e, comma-separated"
    );
  });

  it("refuses --changed-since with no ref", () => {
    expect(() => runnerArgs(["--changed-since", "--retries", "0"])).toThrow(
      "--changed-since takes a git ref"
    );
  });
});

// CI restores the apps' build from its cache: a shard must not build again.
describe("buildsApps", () => {
  it("builds the checkout's apps by default", () => {
    expect(buildsApps({})).toBe(true);
  });

  it("does not build when the build is here already", () => {
    expect(buildsApps({ built: true })).toBe(false);
  });

  it("does not build when it tests images", () => {
    expect(buildsApps({ erpImage: "carbon/erp:abc" })).toBe(false);
  });
});

// A machine of the browser tests runs the files dealt to it by their last
// times, so the machines end together; --shard gives each the same count.
describe("takeShard", () => {
  it("takes --shard and its machine out of Playwright's arguments", () => {
    expect(takeShard(["sales", "--shard", "2/4", "--retries", "0"])).toEqual({
      args: ["sales", "--retries", "0"],
      shard: { current: 2, total: 4 }
    });
  });

  it("leaves arguments with no --shard as they are", () => {
    expect(takeShard(["sales"])).toEqual({ args: ["sales"] });
  });
});

describe("dealFiles", () => {
  it("deals the longest file first, each to the machine with the least time so far", () => {
    // a 100, b 80 on the other, c 60 on b's, d 40 on a's, and e 30 on the
    // first of two even machines: 170 and 140.
    expect(
      dealFiles(
        ["a", "b", "c", "d", "e"],
        { a: 100, b: 80, c: 60, d: 40, e: 30 },
        2
      )
    ).toEqual([
      ["a", "d", "e"],
      ["b", "c"]
    ]);
  });

  it("counts a file with no time yet as the median of the others", () => {
    // x counts 60, the median of 100 and 20: it goes before b.
    expect(dealFiles(["a", "b", "x"], { a: 100, b: 20 }, 2)).toEqual([
      ["a"],
      ["x", "b"]
    ]);
  });

  it("deals files with no times at all evenly, by name", () => {
    expect(dealFiles(["c", "a", "b"], {}, 2)).toEqual([["a", "c"], ["b"]]);
  });

  it("leaves a machine with nothing when there are fewer files than machines", () => {
    expect(dealFiles(["a"], { a: 5 }, 3)).toEqual([["a"], [], []]);
  });
});

describe("parseTimes", () => {
  // The times come from runs of pull request code.
  it("keeps only test files with a time of zero or more", () => {
    expect(
      parseTimes({
        "sales/quote.e2e.ts": 1200,
        "../etc/passwd": 5,
        "sales/order.e2e.ts": -1,
        "items/part.e2e.ts": "fast"
      })
    ).toEqual({ "sales/quote.e2e.ts": 1200 });
  });

  it("has no times for anything that is not an object of them", () => {
    expect(parseTimes([1, 2])).toBeUndefined();
    expect(parseTimes({})).toBeUndefined();
  });
});

describe("listedFiles", () => {
  it("is the test files of Playwright's --list report, nested suites included", () => {
    expect(
      listedFiles({
        suites: [
          {
            file: "b.e2e.ts",
            specs: [],
            suites: [{ specs: [{ file: "b.e2e.ts" }] }]
          },
          {
            file: "a.e2e.ts",
            specs: [{ file: "a.e2e.ts" }, { file: "a.e2e.ts" }]
          },
          { file: "empty.e2e.ts", specs: [] }
        ]
      })
    ).toEqual(["a.e2e.ts", "b.e2e.ts"]);
  });
});
