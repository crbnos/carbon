// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  observedPost,
  postsTodayInstead,
  rampBillPostingDate
} from "./ramp-sync-bill";

// Staging, posting and confirming are in the ERP's database tests
// (ramp-sync-bill.test.ts).

type Observed = Parameters<typeof observedPost>[1];

const read = (status: string): Observed => ({
  data: { status } as Observed["data"],
  error: null
});

describe("observedPost", () => {
  it.each<[string, Observed, string | undefined, unknown]>([
    ["a posted invoice", read("Open"), undefined, { readableId: "PI-1" }],
    [
      "a posted invoice whose response was lost",
      read("Open"),
      "response lost",
      { readableId: "PI-1" }
    ],
    [
      "a clean response that left it Pending",
      read("Pending"),
      undefined,
      { fail: "Invoice PI-1 is Pending, not posted" }
    ],
    [
      "a refused post",
      read("Draft"),
      "Period is closed",
      { fail: "Invoice PI-1 is Draft, not posted: Period is closed" }
    ],
    [
      "an invoice that could not be read back",
      { data: null, error: { message: "connection reset" } },
      undefined,
      { fail: "Invoice PI-1 is unobservable, not posted: connection reset" }
    ]
  ])("answers for %s", (_, observed, postError, outcome) => {
    expect(observedPost("PI-1", observed, postError)).toEqual(outcome);
  });
});

// A bill belongs to the period its accountant chose in Ramp, not the day it synced.
describe("rampBillPostingDate", () => {
  it.each([
    [
      "the accounting date over the invoice date",
      { accounting_date: "2026-11-26", issued_at: "2026-11-20T00:00:00Z" },
      "2026-11-26"
    ],
    [
      "the invoice date when no accounting date is set",
      { accounting_date: null, issued_at: "2026-11-20T00:00:00Z" },
      "2026-11-20"
    ],
    ["no date when the bill has neither", { issued_at: null }, null],
    // The posting refuses a malformed date before it runs, and the claimed
    // invoice would stay Pending.
    [
      "the invoice date when the accounting date is not a calendar date",
      { accounting_date: "11/26/2026", issued_at: "2026-11-20T00:00:00Z" },
      "2026-11-20"
    ],
    [
      "the invoice date when the accounting date is empty",
      { accounting_date: "", issued_at: "2026-11-20T00:00:00Z" },
      "2026-11-20"
    ],
    [
      "no date when neither is a calendar date",
      { accounting_date: "2026-02-30", issued_at: "soon" },
      null
    ]
  ])("gives %s", (_case, bill, date) => {
    expect(rampBillPostingDate(bill)).toBe(date);
  });
});

// A failed post says nothing about the date: posting it today would book the
// bill in the wrong period for good.
describe("postsTodayInstead", () => {
  it.each([
    [
      "posts today when the post refused the date",
      { status: "Draft", refused: true },
      true
    ],
    [
      "keeps the bill's date when the post failed",
      { status: "Draft", refused: false },
      false
    ],
    [
      "keeps the bill's date when the invoice is still Pending",
      { status: "Pending", refused: true },
      false
    ],
    ["keeps the bill's date when the invoice could not be read", {}, false]
  ])("%s", (_case, dated, answer) => {
    expect(postsTodayInstead(dated)).toBe(answer);
  });
});
