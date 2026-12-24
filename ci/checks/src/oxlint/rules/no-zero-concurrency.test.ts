// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findings, snippets } from "../findings";
import { noZeroConcurrency } from "./no-zero-concurrency";

describe("no-zero-concurrency", () => {
  it("flags the shape the bug shipped in, in every handler of a file", () => {
    expect(
      findings(
        noZeroConcurrency,
        `inngest.createFunction({
  id: "event-handler-webhook",
  concurrency: {
    limit: 0,
    key: "event.data.data.table"
  }
});
inngest.createFunction({ concurrency: { limit: 0 } });`
      ).map(({ line, snippet }) => [line, snippet])
    ).toEqual([
      [4, "limit: 0"],
      [8, "limit: 0"]
    ]);
  });

  it("accepts a real limit, and a limit of 0 that is not about concurrency", () => {
    expect(
      snippets(
        noZeroConcurrency,
        `const config = { concurrency: { limit: 1, key: "x" }, limit: 0 };
const plain = { concurrency: 1 };
const query = { limit: 0, offset: 0 };`
      )
    ).toEqual([]);
  });
});
