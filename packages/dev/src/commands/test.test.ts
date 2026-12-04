// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { buildsApps, runnerArgs } from "./test.js";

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
