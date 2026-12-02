// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { sqlSummary } from "./test.js";

describe("sqlSummary", () => {
  it("counts the SQL files as Vitest counts test files", () => {
    expect(sqlSummary(52, [])).toBe(
      [
        "",
        "## SQL tests 🟢",
        "",
        "```text",
        " Test Files  52 passed (52)",
        "```",
        ""
      ].join("\n")
    );
  });

  it("gives a file that failed the end of what psql printed", () => {
    const output = Array.from({ length: 40 }, (_, line) => `line ${line}`)
      .concat("psql:x.test.sql:9: ERROR:  expected 1, got ```2```")
      .join("\n");
    const summary = sqlSummary(52, [{ file: "x.test.sql", output }]);
    expect(summary).toContain("## SQL tests 🔴");
    expect(summary).toContain(" Test Files  1 failed | 51 passed (52)");
    expect(summary).toContain("**× tests/integration/sql/x.test.sql**");
    expect(summary).toContain(
      "psql:x.test.sql:9: ERROR:  expected 1, got '''2'''"
    );
    expect(summary).not.toContain("line 25\n");
    expect(summary).toContain("line 26\n");
  });
});
