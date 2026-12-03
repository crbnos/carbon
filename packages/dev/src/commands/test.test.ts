// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { runnerArgs } from "./test.js";

// Playwright refuses an option it does not know, and CI passes this one.
describe("runnerArgs", () => {
  it("takes --changed-since and its ref out of Playwright's arguments", () => {
    expect(
      runnerArgs(["sales", "--changed-since", "abc123", "--shard", "1/4"])
    ).toEqual({ args: ["sales", "--shard", "1/4"], changedSince: "abc123" });
  });

  it("refuses --changed-since with no ref", () => {
    expect(() => runnerArgs(["--changed-since", "--retries", "0"])).toThrow(
      "--changed-since takes a git ref"
    );
  });
});
