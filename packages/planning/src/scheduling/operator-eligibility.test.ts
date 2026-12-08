// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseAbsolute } from "@internationalized/date";
import { expect, it } from "vitest";
import {
  clipToQualification,
  isEligibleOperator,
  type QualifiedEmployee
} from "./operator-eligibility.ts";

const utc = (iso: string) => parseAbsolute(iso, "UTC").toDate().getTime();

const opStart = utc("2026-07-17T08:00:00.000Z");

function employee(
  overrides: Partial<QualifiedEmployee> = {}
): QualifiedEmployee {
  return {
    employeeId: "emp-1",
    expiresAt: null,
    ...overrides
  };
}

it("expired-as-of-op-start is excluded from the pool", () => {
  const expired = employee({ expiresAt: "2026-07-07" });
  expect(isEligibleOperator(expired, opStart)).toBe(false);
});

it("expiring after the op start still counts", () => {
  const stillValid = employee({ expiresAt: "2026-07-20" });
  expect(isEligibleOperator(stillValid, opStart)).toBe(true);
});

it("expiring exactly on the op start date is excluded (strict >)", () => {
  const expiresToday = employee({ expiresAt: "2026-07-17" });
  expect(isEligibleOperator(expiresToday, opStart)).toBe(false);
});

it("null expiry never expires", () => {
  expect(isEligibleOperator(employee(), opStart)).toBe(true);
});

it("expiry boundary respects the factory time zone", () => {
  const employee: QualifiedEmployee = {
    employeeId: "emp-1",
    expiresAt: "2026-07-21"
  };
  // 20:00 UTC on the 20th is already the 21st in India: the qualification
  // expiring on the 21st is expired-as-of-start there, but not in UTC.
  const start = utc("2026-07-20T20:00:00.000Z");
  expect(isEligibleOperator(employee, start, "UTC")).toBe(true);
  expect(isEligibleOperator(employee, start, "Asia/Kolkata")).toBe(false);
});

// America/Chicago is UTC-5 in late October 2026.
it("a qualification ends at the start of its expiry day in the factory zone", () => {
  const windows = [
    // Mon 26 Oct 06:00-14:30 local: before expiry, kept whole
    { start: utc("2026-10-26T11:00:00Z"), end: utc("2026-10-26T19:30:00Z") },
    // a night shift Mon 22:00 -> Tue 06:00 local: cut at Tue 00:00 local
    { start: utc("2026-10-27T03:00:00Z"), end: utc("2026-10-27T11:00:00Z") },
    // Thu 29 Oct 06:00-14:30 local: after expiry, dropped
    { start: utc("2026-10-29T11:00:00Z"), end: utc("2026-10-29T19:30:00Z") }
  ];

  expect(clipToQualification(windows, "2026-10-27", "America/Chicago")).toEqual(
    [
      { start: utc("2026-10-26T11:00:00Z"), end: utc("2026-10-26T19:30:00Z") },
      { start: utc("2026-10-27T03:00:00Z"), end: utc("2026-10-27T05:00:00Z") }
    ]
  );
});

it("a qualification with no expiry keeps every window", () => {
  const windows = [{ start: opStart, end: opStart + 3_600_000 }];
  expect(clipToQualification(windows, null, "America/Chicago")).toEqual(
    windows
  );
});
