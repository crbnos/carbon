// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { isBucketGone } from "./purge-company";

describe("isBucketGone", () => {
  it.each([
    ["storage's not-found status", { statusCode: "404" }],
    ["a not-found message", new Error("Bucket not found")]
  ])("treats %s as a bucket already removed", async (_, error) => {
    expect(await isBucketGone(error)).toBe(true);
  });

  it.each([
    ["a timeout", new Error("timeout")],
    [
      "a bucket still holding files",
      new Error("The bucket you tried to delete is not empty")
    ]
  ])("keeps %s as a failure", async (_, error) => {
    expect(await isBucketGone(error)).toBe(false);
  });
});
