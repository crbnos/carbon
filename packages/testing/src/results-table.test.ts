// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  mergeReports,
  renderResultsTable,
  type TableResult
} from "./results-table";

const passed: TableResult = {
  status: "passed",
  file: "sales/customer.e2e.ts",
  titlePath: ["sales.customer", "a new customer is saved as entered"],
  attempts: [{ durationMs: 20_300 }]
};
const failed: TableResult = {
  status: "failed",
  file: "invoicing/purchase-invoice.e2e.ts",
  titlePath: [
    "invoicing.purchase-invoice",
    "a paid invoice | is <b>closed</b>"
  ],
  attempts: [
    { durationMs: 60_000 },
    {
      durationMs: 65_400,
      error: {
        message:
          "purchaseInvoice.assert.hasStatus: the page does not show Open: expect.toBeVisible failed",
        source: { file: "records/invoicing/purchase-invoice.ts", line: 80 }
      }
    }
  ]
};
const report = (results: TableResult[]) => ({
  run: {
    durationMs: 125_000,
    summary: { passed: results.filter((r) => r.status === "passed").length },
    results
  }
});

describe("renderResultsTable", () => {
  it("is a headline and a folded list when every test passed", () => {
    expect(renderResultsTable(report([passed]))).toBe(
      [
        "### 🟢 Browser tests: 1 passed <sub>in 2m 05s</sub>",
        "",
        "<details><summary>1 passed</summary>",
        "",
        "| | Test | Time |",
        "|:-:|---|--:|",
        "| 🟢 | **sales** › a new customer is saved as entered | 20s |",
        "",
        "</details>",
        ""
      ].join("\n")
    );
  });

  it("gives a failed test a row with why, where and its whole time", () => {
    const table = renderResultsTable(report([passed, failed]), {
      sourceUrl: (file, line) => `https://example.test/${file}#L${line}`
    });
    expect(table).toContain("### 🔴 Browser tests: 1 failed, 1 passed");
    expect(table).toContain(
      "| 🔴 | **invoicing** › a paid invoice \\| is \\<b\\>closed\\</b\\> | purchaseInvoice.assert.hasStatus: the page does not show Open: expect.toBeVisible<br><sub>[purchase-invoice.ts:80](https://example.test/records/invoicing/purchase-invoice.ts#L80)</sub> | 2m 05s |"
    );
  });
});

describe("a test that timed out", () => {
  it("makes the run red, in the rows of what failed", () => {
    const timedOut: TableResult = { ...passed, status: "timed-out" };
    const table = renderResultsTable(report([passed, timedOut]));
    expect(table).toContain("### 🔴 Browser tests: 1 failed, 1 passed");
    expect(table).toContain("| timed-out | 20s |");
  });
});

describe("mergeReports", () => {
  it("is every shard's results, with the time of the slowest", () => {
    const slow = report([failed]);
    const merged = mergeReports([
      report([passed]),
      { run: { ...slow.run, durationMs: 300_000 } }
    ]);
    expect(merged.run.results).toEqual([passed, failed]);
    expect(merged.run.summary.passed).toBe(1);
    expect(renderResultsTable(merged)).toContain(
      "### 🔴 Browser tests: 1 failed, 1 passed <sub>in 5m 00s</sub>"
    );
  });
});
