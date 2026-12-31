// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { Constants } from "../constants";
import {
  PAGES,
  type Page,
  type PageId,
  pageGate,
  pageOfRow,
  pageOfTable,
  pageOfUrl,
  pagesOfUrl,
  routeUrl,
  tableReadGate,
  urlCoverage,
  urlSegments
} from "./registry";
import { holdsGate, widenReads } from "./resolve";

/** The rendered policies of a table, one per line. */

/** Every `<key>_<action>` an employee permission check in SQL names. */

/** The modules a read admits View on any page of (get_companies_with_module_view). */

/** Whether SQL checks a permission, not only "employee". */

/** A caller who holds View on these pages in company c1, and nothing else. */
const viewOf = (...pages: string[]) =>
  Object.fromEntries(
    pages.map((page) => [
      page,
      { view: ["c1"], create: [], update: [], delete: [] }
    ])
  );
const reads = (table: string, ...pages: string[]) =>
  holdsGate(viewOf(...pages), tableReadGate(table), "c1");

describe("PAGES", () => {
  // A read already admits View on any page of the owning page's module, so a
  // reader in that module changes nothing; a table every employee reads needs
  // no reader at all.
  it("picks rows of an enum column by a value of its enum", () => {
    const enums: Record<string, readonly string[]> = {
      "item.type": Constants.public.Enums.itemType,
      "revenueRecognitionRun.type": Constants.public.Enums.runType,
      "enforcementRule.family": Constants.public.Enums.enforcementRuleFamily
    };
    const problems = (PAGES as readonly Page[]).flatMap((page) => {
      if (typeof page.where?.value !== "string") return [];
      const values = enums[`${page.where.table}.${page.where.column}`];
      if (!values)
        return [
          `${page.id}: ${page.where.table}.${page.where.column} is not listed here`
        ];
      return values.includes(page.where.value)
        ? []
        : [`${page.id}: ${page.where.value} is no value of the enum`];
    });
    expect(problems).toEqual([]);
  });

  // The checks below read the rendered SQL by these names: a renamed helper, or
  // a call in a new form, would leave them nothing to check.
});

describe("pageOfUrl", () => {
  it("takes the page whose longest path covers the URL", () => {
    expect(pageOfUrl("/x/inventory/receipts")).toBe("inventory.receipts");
    expect(pageOfUrl("/x/inventory/receipts/")).toBe("inventory.receipts");
    expect(pageOfUrl("/x/inventory/receipts?status=Draft")).toBe(
      "inventory.receipts"
    );
    expect(pageOfUrl("/x/purchase-invoice/pi1/details")).toBe(
      "invoicing.purchaseInvoices"
    );
  });

  it("gives every URL of every path the pages that splitting each path again gives", () => {
    const urls = PAGES.flatMap((page) =>
      page.paths.flatMap((path) => {
        const filled = path.replaceAll(/\$[^/]+/g, "id1");
        return [
          path,
          filled,
          `${filled}/`,
          `${filled}/more/deeper`,
          `${filled}?tab=1#top`,
          `${filled}X`,
          filled.split("/").slice(0, -1).join("/")
        ];
      })
    );
    urls.push("", "/", "/x", "/somewhere/else", "x/inventory/receipts");
    for (const url of urls)
      expect(pagesOfUrl(url, PAGES), url).toEqual(resplit(url, PAGES));
    // Every URL against every path, the slow way, on purpose: about 0.2 s
    // alone, and over the default 5 s on a CI runner that runs the other
    // packages' tests beside it.
  }, 60_000);

  it("keeps a tie in the order of the pages it is given", () => {
    const pages = [
      { id: "b", paths: ["/x/$id/files", "/x/part"] },
      { id: "a", paths: ["/x/part/files"] },
      { id: "c", paths: ["/x/part/$tab"] }
    ];
    for (const url of ["/x/part/files", "/x/part", "/x/tool/files", "/y"])
      expect(pagesOfUrl(url, pages), url).toEqual(resplit(url, pages));
    expect(pagesOfUrl("/x/part/files", pages)).toEqual(["b", "a", "c"]);
    expect(pagesOfUrl("/x/part/files", [...pages].reverse())).toEqual([
      "c",
      "a",
      "b"
    ]);
  });
});

/** `pagesOfUrl` with every path split on every call, by the exported parts. */
function resplit(
  pathname: string,
  pages: readonly { id: string; paths: readonly string[] }[]
): string[] {
  const url = urlSegments(pathname);
  let best = 0;
  let found: string[] = [];
  for (const page of pages)
    for (const path of page.paths) {
      const length = urlCoverage(path, url);
      if (length === 0 || length < best) continue;
      if (length > best) found = [];
      best = length;
      if (!found.includes(page.id)) found.push(page.id);
    }
  return found;
}

describe("pageOfRow", () => {
  it("is undefined when no where matches, or for an unknown or child table", () => {
    expect(pageOfRow("item", { type: "Fixture" })).toBeUndefined();
    expect(pageOfRow("memo", {})).toBeUndefined();
    expect(pageOfRow("nowhere", {})).toBeUndefined();
    expect(pageOfRow("purchaseReturnOrderCreditLine", {})).toBeUndefined();
  });
});

describe("pageOfTable", () => {
  it("is pageOfRow for a table some page owns", () => {
    expect(pageOfTable("charge")).toBe("invoicing.charges");
    expect(pageOfTable("revenueRecognitionRun", { type: "Lease" })).toBe(
      "accounting.leases"
    );
  });

  it("throws when no page owns the row", () => {
    expect(() => pageOfTable("nowhere")).toThrow("No page owns nowhere");
    expect(() => pageOfTable("memo")).toThrow("No page owns memo");
  });
});

// A private table and its page, beside another page of the same module.
const PRIVATE_READS: [string, PageId, PageId][] = [
  ["apiKey", "settings.apiKeys", "settings.printing"],
  ["apiKeyRateLimit", "settings.apiKeys", "settings.printing"],
  ["webhook", "settings.webhooks", "settings.printing"],
  ["integrationConnection", "settings.integrations", "settings.printing"],
  ["supplierBankAccount", "accounting.bankAccounts", "accounting.paymentTerms"],
  ["customerBankAccount", "accounting.bankAccounts", "accounting.paymentTerms"],
  ["bankAccount", "accounting.companyBankAccounts", "accounting.bankAccounts"],
  [
    "bankStatement",
    "accounting.bankReconciliation",
    "accounting.companyBankAccounts"
  ],
  [
    "bankStatementLine",
    "accounting.bankReconciliation",
    "accounting.reporting"
  ],
  [
    "bankReconciliation",
    "accounting.bankReconciliation",
    "accounting.bankAccounts"
  ],
  [
    "bankReconciliationMatch",
    "accounting.bankReconciliation",
    "accounting.reporting"
  ],
  [
    "bankReconciliationMatchStatementLine",
    "accounting.bankReconciliation",
    "accounting.reporting"
  ],
  [
    "bankReconciliationMatchJournalLine",
    "accounting.bankReconciliation",
    "accounting.journalEntries"
  ],
  ["bankMatchingRule", "accounting.bankReconciliation", "accounting.reporting"],
  [
    "accountingCutoverBankItem",
    "accounting.bankReconciliation",
    "accounting.reporting"
  ],
  ["timeCardEntry", "people.timecards", "people.employees"],
  ["payrollPeriodTotal", "people.payrollTotals", "people.holidays"]
] as const;

describe("privateReads", () => {
  it.each(PRIVATE_READS)(
    "reads %s on %s only, not with %s",
    (table, page, sibling) => {
      expect(tableReadGate(table).anyOf).toEqual([{ [page]: "View" }]);
      expect(reads(table, page)).toBe(true);
      expect(reads(table, sibling)).toBe(false);
    }
  );

  it("keeps companyIntegration a read of any Settings page", () => {
    expect(reads("companyIntegration", "settings.printing")).toBe(true);
  });

  it.each(PRIVATE_READS)(
    "does not widen a View gate on %s's page %s to its module",
    (_table, page) => {
      const gate = pageGate(page, "View");
      expect(widenReads(gate)).toBe(gate);
    }
  );
});

// A service-function read of these pages needs the page; RLS reads the module.
describe("exactReads", () => {
  it("keeps the table read gate module-wide, as RLS reads it", () => {
    expect(reads("journal", "accounting.paymentTerms")).toBe(true);
  });
});

describe("routeUrl", () => {
  it("drops layout and index segments and splits on dots", () => {
    expect(routeUrl("part+/$itemId.sales.rental-rates.new.tsx")).toBe(
      "/x/part/$itemId/sales/rental-rates/new"
    );
    expect(routeUrl("inventory+/_index.tsx")).toBe("/x/inventory");
  });

  it("keeps an escaped dot inside its segment", () => {
    expect(routeUrl("invoicing+/sales[.]csv.tsx")).toBe(
      "/x/invoicing/sales.csv"
    );
  });
});
