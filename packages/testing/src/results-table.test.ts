// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  fileTimes,
  mergeReports,
  renderResultsTable,
  type TableReport,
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
  it("counts files and tests as Vitest does, and folds every file under them", () => {
    expect(renderResultsTable(report([passed]))).toBe(
      [
        "### 🟢 Browser tests passed",
        "",
        "```text",
        " Test Files  1 passed (1)",
        "      Tests  1 passed (1)",
        "   Duration  2m 05s",
        "```",
        "",
        "<details><summary>All 1 tests in 1 files</summary>",
        "",
        "```text",
        " ✓ sales/customer.e2e.ts (1 test) 20s",
        "   ✓ a new customer is saved as entered 20s",
        "```",
        "",
        "</details>",
        ""
      ].join("\n")
    );
  });

  it("gives a failed test its file, why, where and its whole time, above the list", () => {
    const table = renderResultsTable(report([passed, failed]), {
      sourceUrl: (file, line) => `https://example.test/${file}#L${line}`
    });
    expect(table).toContain("### 🔴 Browser tests: 1 failed");
    expect(table).toContain(" Test Files  1 failed | 1 passed (2)");
    expect(table).toContain("      Tests  1 failed | 1 passed (2)");
    expect(table).toContain(
      [
        "**× invoicing/purchase-invoice.e2e.ts › a paid invoice \\| is \\<b\\>closed\\</b\\>** · 2m 05s",
        "> purchaseInvoice.assert.hasStatus: the page does not show Open: expect.toBeVisible",
        "> [records/invoicing/purchase-invoice.ts:80](https://example.test/records/invoicing/purchase-invoice.ts#L80)"
      ].join("\n")
    );
    // The file that failed is first in the list.
    expect(table).toContain(
      [
        "```text",
        " ❯ invoicing/purchase-invoice.e2e.ts (1 test | 1 failed) 2m 05s",
        "   × a paid invoice | is <b>closed</b> 2m 05s",
        " ✓ sales/customer.e2e.ts (1 test) 20s"
      ].join("\n")
    );
  });

  it("keeps a test's text from closing the list's code block", () => {
    const ticked: TableResult = {
      ...passed,
      titlePath: ["sales.customer", "a ```name``` @someone"]
    };
    const table = renderResultsTable(report([ticked]));
    expect(table).toContain("   ✓ a '''name''' @someone 20s");
    expect(table.match(/```/g)).toHaveLength(4);
  });
});

describe("a test that timed out", () => {
  it("makes the run red, with its status as why", () => {
    const timedOut: TableResult = { ...passed, status: "timed-out" };
    const table = renderResultsTable(report([timedOut]));
    expect(table).toContain("### 🔴 Browser tests: 1 failed");
    expect(table).toContain("> timed-out");
  });
});

describe("a test that passed on a second try", () => {
  it("is counted as flaky, in a run that is not red", () => {
    const flaky: TableResult = { ...failed, status: "flaky" };
    const table = renderResultsTable(report([passed, flaky]));
    expect(table).toContain(
      "### 🟡 Browser tests passed, some on a second try"
    );
    expect(table).toContain("      Tests  1 flaky | 1 passed (2)");
    expect(table).toContain("**~ invoicing/purchase-invoice.e2e.ts › ");
  });
});

describe("mergeReports", () => {
  it("is one run: every shard's results, with the time of the slowest", () => {
    const slow = report([failed]);
    const merged = mergeReports([
      report([passed]),
      { run: { ...slow.run, durationMs: 300_000 } }
    ]);
    expect(merged.run.results).toEqual([passed, failed]);
    const table = renderResultsTable(merged);
    expect(table).toContain("      Tests  1 failed | 1 passed (2)");
    expect(table).toContain("   Duration  5m 00s");
  });

  it("counts a test every shard ran once, by its worst result and longest time", () => {
    const setup: TableResult = {
      status: "passed",
      file: "onboarding.setup.e2e.ts",
      titlePath: ["sign in and onboard"],
      attempts: [{ durationMs: 19_000 }]
    };
    const slower = { ...setup, attempts: [{ durationMs: 27_000 }] };
    const table = renderResultsTable(
      mergeReports([report([setup, passed]), report([slower])])
    );
    expect(table).toContain("      Tests  2 passed (2)");
    expect(table).toContain("   ✓ sign in and onboard 27s");

    const broke = { ...setup, status: "failed" };
    expect(
      renderResultsTable(mergeReports([report([setup]), report([broke])]))
    ).toContain("      Tests  1 failed (1)");
  });
});

describe("a report for a comment", () => {
  it("is the summary alone: the counts and each failure, with no list", () => {
    const summary = renderResultsTable(report([passed, failed]), {
      list: false
    });
    expect(summary).toContain("      Tests  1 failed | 1 passed (2)");
    expect(summary).toContain("**× invoicing/purchase-invoice.e2e.ts › ");
    expect(summary).not.toContain("<details>");
    expect(summary).not.toContain("sales/customer.e2e.ts");
  });

  it("names 20 failures and counts the rest", () => {
    const many = Array.from({ length: 23 }, (_, index) => ({
      ...failed,
      titlePath: ["invoicing", `test ${index}`]
    }));
    const summary = renderResultsTable(report(many), { list: false });
    expect(summary.match(/^\*\*× /gm)).toHaveLength(20);
    expect(summary).toContain("…and 3 more that did not pass.");
  });
});

describe("a run that did not finish", () => {
  it("is red when it timed out, whatever its tests did", () => {
    const table = renderResultsTable({
      run: { ...report([passed]).run, status: "timedout" }
    });
    expect(table).toContain("### 🔴 Browser tests did not finish");
    expect(table).toContain("> The run timed out.");
  });

  it("is red when it failed with no test failing, as when the apps did not start", () => {
    const table = renderResultsTable({
      run: { ...report([]).run, status: "failed" }
    });
    expect(table).toContain("### 🔴 Browser tests did not finish");
    expect(table).toContain("> The run failed outside its tests.");
  });

  it("keeps the count of failed tests when failed tests failed it", () => {
    const table = renderResultsTable({
      run: { ...report([failed]).run, status: "failed" }
    });
    expect(table).toContain("### 🔴 Browser tests: 1 failed");
    expect(table).not.toContain("did not finish");
  });

  it("says how many of its machines sent no report", () => {
    const merged = mergeReports(
      [
        { run: { ...report([passed]).run, status: "passed" } },
        { run: { ...report([passed]).run, status: "passed" } }
      ],
      4
    );
    expect(merged.run.missing).toBe(2);
    const table = renderResultsTable(merged);
    expect(table).toContain("### 🔴 Browser tests did not finish");
    expect(table).toContain(
      "> 2 of its machines sent no report: their tests are not counted."
    );
  });
});

describe("fileTimes", () => {
  // What the next run deals files to machines by (`crbn test`, --shard).
  it("is the time each file's tests took, every try, halfway from its earlier time, and the earlier times of the files this run left out", () => {
    const run: TableReport = {
      run: {
        summary: { passed: 3 },
        results: [
          {
            ...passed,
            file: "sales/quote.e2e.ts",
            attempts: [{ durationMs: 40_000 }]
          },
          {
            ...passed,
            file: "sales/quote.e2e.ts",
            attempts: [{ durationMs: 90_000 }, { durationMs: 20_000 }]
          },
          {
            ...passed,
            file: "items/part.e2e.ts",
            attempts: [{ durationMs: 15_000 }]
          }
        ]
      }
    };
    expect(
      fileTimes(run, {
        "sales/quote.e2e.ts": 10_000,
        "inventory/receipt.e2e.ts": 50_000
      })
    ).toEqual({
      "inventory/receipt.e2e.ts": 50_000,
      "items/part.e2e.ts": 15_000,
      // 150 s this run, 10 s before.
      "sales/quote.e2e.ts": 80_000
    });
  });
});
