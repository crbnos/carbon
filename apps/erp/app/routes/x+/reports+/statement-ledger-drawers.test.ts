// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { Database } from "@carbon/database";
import {
  type ExpandedClaims,
  holdsGate,
  type PageGate
} from "@carbon/database/access";
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ledgerPathFor } from "~/modules/accounting/accounting.utils";
import { loader as chartLedger } from "../accounting+/charts.ledger.$accountId";
import { loader as balanceSheetLedger } from "./balance-sheet.$accountId";
import { resolveGeneralLedgerRequest } from "./general-ledger.server";
import { loader as incomeStatementLedger } from "./income-statement.$accountId";
import { loader as trialBalanceLedger } from "./trial-balance.$accountId";

// The loaders' one seam to a session. Its stand-in decides with the real
// `holdsGate`, so a test asserts who is refused, not which gate was passed.
vi.mock("@carbon/auth/auth.server", () => ({ authorize: vi.fn() }));

// 02:30 UTC on 24 November is still 23 November in the company's timezone,
// so a window ending on the UTC day would read a day the report does not.
const NOW = Date.UTC(2026, 10, 24, 2, 30);

type Window = { from: string | null; to: string | null };

/** Claims of a person holding View on `viewPages` in company-1. */
function viewClaims(...viewPages: string[]) {
  return Object.fromEntries(
    viewPages.map((page) => [
      page,
      { view: ["company-1"], create: [], update: [], delete: [] }
    ])
  ) as ExpandedClaims;
}

const holds = (claims: ExpandedClaims) => (gate: PageGate) =>
  holdsGate(claims, gate, "company-1");

/** Signs in a person holding View on `viewPages`: a gate they lack is a 403. */
function signInWith(viewPages: string[], context: object = {}) {
  vi.mocked(authorize).mockImplementation(async (_request, gate) => {
    if (gate && !holds(viewClaims(...viewPages))(gate as PageGate)) {
      throw new Response(null, { status: 403 });
    }
    return context as Awaited<ReturnType<typeof authorize>>;
  });
}

const REPORT_PAGES = ["accounting.reporting", "accounting.chartOfAccounts"];

function ledgerClient() {
  const reads: { lines?: Window; summary?: Window } = {};
  const client = createClient<Database>("http://ledger.test", "key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const resource = url.pathname.split("/").at(-1);
        if (resource === "company") {
          return Response.json([{ timezone: "America/Chicago" }]);
        }
        if (resource === "account") {
          return Response.json({ id: "account-1", name: "Rent Expense" });
        }
        if (resource === "journalLines") {
          const bound = (op: string) =>
            url.searchParams
              .getAll("postingDate")
              .find((value) => value.startsWith(`${op}.`))
              ?.slice(op.length + 1) ?? null;
          reads.lines = { from: bound("gte"), to: bound("lte") };
          return Response.json([], { headers: { "content-range": "*/0" } });
        }
        if (resource === "accountTreeBalancesByCompany") {
          const body = JSON.parse(String(init?.body));
          reads.summary = { from: body.from_date, to: body.to_date };
        }
        return Response.json([]);
      }
    }
  });
  return { client, reads };
}

async function openDrawer(
  loader: typeof incomeStatementLedger | typeof balanceSheetLedger,
  search: string
) {
  const { client, reads } = ledgerClient();
  signInWith([...REPORT_PAGES, "accounting.journalEntries"], {
    client,
    companyId: "company-1",
    companyGroupId: "group-1",
    api: {
      accounting: {
        getAccount: async () => ({
          data: { id: "account-1", name: "Rent Expense" },
          error: null
        })
      }
    }
  });

  const result = await loader({
    request: new Request(`http://localhost/x/report/account-1${search}`),
    params: { accountId: "account-1" },
    context: {}
  } as unknown as Parameters<typeof loader>[0]);

  return {
    shown: { startDate: result.startDate, endDate: result.endDate },
    ...reads
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("income statement ledger drawer", () => {
  it.each([
    ["no dates", "", "2026-06-01", "2026-11-23"],
    ["an end date only", "?endDate=2026-03-31", "2025-10-01", "2026-03-31"],
    ["a start date only", "?startDate=2026-01-01", "2026-01-01", "2026-11-23"],
    ["a malformed end date", "?endDate=last-month", "2026-06-01", "2026-11-23"]
  ])(
    "reads the report's window when the URL has %s",
    async (_case, search, from, to) => {
      expect(await openDrawer(incomeStatementLedger, search)).toEqual({
        shown: { startDate: from, endDate: to },
        lines: { from, to },
        summary: { from, to }
      });
    }
  );
});

describe("balance sheet ledger drawer", () => {
  it.each([
    ["no end date", ""],
    ["a malformed end date", "?endDate=last-month"]
  ])(
    "reads through the company's today when the URL has %s",
    async (_case, search) => {
      expect(await openDrawer(balanceSheetLedger, search)).toEqual({
        shown: { startDate: null, endDate: "2026-11-23" },
        lines: { from: expect.any(String), to: "2026-11-23" },
        summary: { from: expect.any(String), to: "2026-11-23" }
      });
    }
  );
});

// The drawers show journal lines: None on Journal Entries hides them (exactReads).
describe.each([
  ["income statement", incomeStatementLedger],
  ["balance sheet", balanceSheetLedger],
  ["trial balance", trialBalanceLedger],
  ["chart of accounts", chartLedger]
] as const)("the %s ledger drawer", (_name, loader) => {
  it("refuses a person with the report pages but not Journal Entries", async () => {
    signInWith(REPORT_PAGES);
    await expect(
      loader({
        request: new Request("http://localhost/x/report/account-1"),
        params: { accountId: "account-1" },
        context: {}
      } as unknown as Parameters<typeof loader>[0])
    ).rejects.toMatchObject({ status: 403 });
  });
});

// Every report links a row to its drawer through `ledgerPathFor` (`useLedgerPath`): the
// tree props take only its `LedgerPath`. Without the drawer's gate the link is not offered.
describe("the ledger drill-down link", () => {
  const to = (accountId: string) => `/x/ledger/${accountId}`;

  it("is not offered with Reporting or Chart of Accounts View alone", () => {
    expect(
      ledgerPathFor(holds(viewClaims(...REPORT_PAGES)), to)
    ).toBeUndefined();
  });

  it("is offered with Journal Entries View", () => {
    expect(
      ledgerPathFor(
        holds(viewClaims("accounting.reporting", "accounting.journalEntries")),
        to
      )
    ).toBe(to);
  });
});

it("the general ledger refuses a person with the report pages but not Journal Entries", async () => {
  signInWith(REPORT_PAGES);
  await expect(
    resolveGeneralLedgerRequest(
      new Request("http://localhost/x/report/general-ledger")
    )
  ).rejects.toMatchObject({ status: 403 });
});
