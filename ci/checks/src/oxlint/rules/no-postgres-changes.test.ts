// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findings, snippets } from "../findings";
import { noPostgresChanges } from "./no-postgres-changes";

describe("no-postgres-changes", () => {
  it("flags a postgres_changes subscription, at its line", () => {
    expect(
      findings(
        noPostgresChanges,
        `channel.on(
  "postgres_changes",
  { event: "*", schema: "public", table: "job" },
  refresh
);`
      ).map(({ line }) => line)
    ).toEqual([2]);
  });

  it("accepts a broadcast subscription, and the words in prose", () => {
    expect(
      snippets(
        noPostgresChanges,
        `// this used to be a postgres_changes subscription
const hint = "it replaced the postgres_changes subscription";
channel.on("broadcast", { event: "*" }, ({ payload }) => {});`
      )
    ).toEqual([]);
  });
});
