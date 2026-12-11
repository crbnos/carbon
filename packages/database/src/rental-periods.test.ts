// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import {
  billingHorizon,
  calendarMonthCharge,
  defaultRentalRates,
  type ExistingBillingPeriod,
  generatePeriodsForPending,
  generateRentalBillingPeriods,
  monthlyCharge,
  type PeriodSpec,
  type RateLadder,
  type RateUnit,
  rateCharge,
  type ScopedRentalRate
} from "./rental-periods.ts";

/** The agreement currency's settlement precision (USD). */
const DECIMALS = 2;

/** Daily and Weekly units, for the tests that need a sub-month frequency. */
const DAILY = { rateUnit: "Day", rate: 100 } as const;
const WEEKLY = { rateUnit: "Week", rate: 500 } as const;

/** A 28 Days, Advance agreement on a unit at 1,500 a month unless a test
 *  says otherwise. */
const generate = (
  overrides: Partial<Parameters<typeof generateRentalBillingPeriods>[0]>
) =>
  generateRentalBillingPeriods({
    cycle: "28 Days",
    timing: "Advance",
    rateUnit: "Month",
    rate: 1500,
    startDate: "2026-10-01",
    endDate: null,
    returnedAt: null,
    through: "2026-10-01",
    existing: [],
    decimals: DECIMALS,
    ...overrides
  });

const period = (
  periodStart: string,
  periodEnd: string,
  days: number,
  amount: number,
  rateUnitApplied: RateUnit,
  dueOn: string
): PeriodSpec => ({
  periodStart,
  periodEnd,
  days,
  amount,
  rateUnitApplied,
  dueOn,
  isAdjustment: false
});

const invoiced = (
  periodStart: string,
  periodEnd: string,
  amount: number
): ExistingBillingPeriod => ({
  periodStart,
  periodEnd,
  amount,
  status: "Invoiced",
  isAdjustment: false
});

const pending = (
  periodStart: string,
  periodEnd: string,
  amount: number
): ExistingBillingPeriod => ({
  ...invoiced(periodStart, periodEnd, amount),
  status: "Pending"
});

it("rateCharge bills at settlement precision and refuses partial days and a non-finite rate", () => {
  // 3 × 0.1 is 0.30000000000000004 in floating point.
  expect(rateCharge(3, "Day", 0.1, DECIMALS).amount).toEqual(0.3);
  // A rate may carry the storage scale; the charge never does.
  expect(rateCharge(3, "Day", 33.33335, DECIMALS).amount).toEqual(100);
  expect(rateCharge(3, "Day", 33.33335, 0).amount).toEqual(100);
  for (const days of [0, -1, 1.5]) {
    expect(() => rateCharge(days, "Day", 100, DECIMALS)).toThrow(
      "whole number"
    );
  }
  expect(() => rateCharge(3, "Day", Number.NaN, DECIMALS)).toThrow("finite");
});

it("calendarMonthCharge prorates the month rate by the month's own length", () => {
  // 17 of October's 31 days is 822.580645…: billed at settlement precision,
  // because nobody can pay a fraction of a cent.
  expect(
    calendarMonthCharge("2026-10-15", "2026-10-31", 1500, DECIMALS)
  ).toEqual(822.58);
  // 10 of January's 31 days.
  expect(
    calendarMonthCharge("2027-01-01", "2027-01-10", 1500, DECIMALS)
  ).toEqual(483.87);
  // A zero-decimal currency bills whole units.
  expect(calendarMonthCharge("2027-01-01", "2027-01-10", 1500, 0)).toEqual(484);
  // 10 of November's 30 days.
  expect(
    calendarMonthCharge("2026-11-01", "2026-11-10", 1500, DECIMALS)
  ).toEqual(500);
  // A whole month is exactly the rate, leap February included.
  expect(
    calendarMonthCharge("2026-10-01", "2026-10-31", 1500, DECIMALS)
  ).toEqual(1500);
  expect(
    calendarMonthCharge("2028-02-01", "2028-02-29", 1500, DECIMALS)
  ).toEqual(1500);
  expect(() =>
    calendarMonthCharge("2026-10-15", "2026-11-14", 1500, DECIMALS)
  ).toThrow("calendar month");
  expect(() =>
    calendarMonthCharge("2026-10-15", "2026-10-14", 1500, DECIMALS)
  ).toThrow("before");
  expect(() =>
    calendarMonthCharge("2026-10-15", "2026-10-31", Number.NaN, DECIMALS)
  ).toThrow("finite");
});

it("an adjustment is never positive and never repeated", () => {
  // Billed less than the days used are worth: no adjustment either way.
  const underBilled = generate({
    ...WEEKLY,
    endDate: "2026-10-28",
    returnedAt: "2026-10-03",
    through: "2026-10-03",
    existing: [invoiced("2026-10-01", "2026-10-28", 200)]
  });
  expect(underBilled.adjustments).toEqual([]);
  // The credit already exists: the return flow ran twice.
  const alreadyCredited = generate({
    ...WEEKLY,
    endDate: "2026-10-28",
    returnedAt: "2026-10-03",
    through: "2026-10-03",
    existing: [
      invoiced("2026-10-01", "2026-10-28", 2000),
      {
        periodStart: "2026-10-01",
        periodEnd: "2026-10-28",
        amount: -1500,
        status: "Pending",
        isAdjustment: true
      }
    ]
  });
  expect(alreadyCredited.adjustments).toEqual([]);
  expect(alreadyCredited.create).toEqual([]);
});

it("a period billed in advance that the unit never reached is credited in full", () => {
  const plan = generate({
    endDate: "2026-11-25",
    returnedAt: "2026-10-20",
    through: "2026-10-20",
    existing: [
      invoiced("2026-10-01", "2026-10-28", 1500),
      invoiced("2026-10-29", "2026-11-25", 1500)
    ]
  });
  expect(plan.adjustments).toEqual([
    {
      periodStart: "2026-10-29",
      periodEnd: "2026-11-25",
      days: 0,
      amount: -1500,
      rateUnitApplied: null,
      dueOn: "2026-10-20",
      isAdjustment: true
    }
  ]);
});

it("a Pending period the return falls inside is re-cut; later ones are not re-created", () => {
  const plan = generate({
    ...DAILY,
    endDate: "2026-11-25",
    returnedAt: "2026-10-03",
    through: "2026-10-03",
    existing: [
      pending("2026-10-01", "2026-10-28", 2800),
      pending("2026-10-29", "2026-11-25", 2800)
    ]
  });
  expect(plan.recut).toEqual([
    {
      periodStart: "2026-10-01",
      periodEnd: "2026-10-03",
      days: 3,
      amount: 300,
      rateUnitApplied: "Day",
      dueOn: "2026-10-01"
    }
  ]);
  expect(plan.create).toEqual([]);
  expect(plan.adjustments).toEqual([]);
  // Running again over the re-cut row changes nothing.
  const again = generate({
    ...DAILY,
    endDate: "2026-11-25",
    returnedAt: "2026-10-03",
    through: "2026-10-03",
    existing: [pending("2026-10-01", "2026-10-03", 300)]
  });
  expect(again).toEqual({ create: [], recut: [], adjustments: [] });
});

it("an arrears period re-cut at a return falls due on its new last day", () => {
  const plan = generate({
    ...DAILY,
    timing: "Arrears",
    endDate: "2026-11-25",
    returnedAt: "2026-10-03",
    through: "2026-10-03",
    existing: [pending("2026-10-01", "2026-10-28", 2800)]
  });
  expect(plan.recut).toEqual([
    {
      periodStart: "2026-10-01",
      periodEnd: "2026-10-03",
      days: 3,
      amount: 300,
      rateUnitApplied: "Day",
      dueOn: "2026-10-03"
    }
  ]);
});

it("Calendar Month: a unit still out past the end date keeps billing (holdover)", () => {
  const holdover = generate({
    cycle: "Calendar Month",
    endDate: "2026-10-31",
    through: "2026-11-05"
  });
  expect(holdover.create).toEqual([
    period("2026-10-01", "2026-10-31", 31, 1500, "Month", "2026-10-01"),
    period("2026-11-01", "2026-11-30", 30, 1500, "Month", "2026-11-01")
  ]);
  const returned = generate({
    cycle: "Calendar Month",
    endDate: "2026-10-31",
    returnedAt: "2026-11-10",
    through: "2026-11-10"
  });
  expect(returned.create).toEqual([
    period("2026-10-01", "2026-10-31", 31, 1500, "Month", "2026-10-01"),
    period("2026-11-01", "2026-11-10", 10, 500, "Month", "2026-11-01")
  ]);
  // A mid-month end date is a hard cut: the holdover starts the day after,
  // and the two halves add up to the month.
  const midMonth = generate({
    cycle: "Calendar Month",
    endDate: "2026-11-15",
    through: "2026-11-20"
  });
  expect(
    midMonth.create.map((row) => [row.periodStart, row.periodEnd, row.amount])
  ).toEqual([
    ["2026-10-01", "2026-10-31", 1500],
    ["2026-11-01", "2026-11-15", 750],
    ["2026-11-16", "2026-11-30", 750]
  ]);
});

it("Monthly: an advance-billed period is credited for the unused days", () => {
  const plan = generate({
    cycle: "Monthly",
    startDate: "2026-10-07",
    endDate: "2027-10-06",
    returnedAt: "2026-10-16",
    through: "2026-10-16",
    existing: [invoiced("2026-10-07", "2026-11-06", 1500)]
  });
  // 10 of the period's 31 days used: 483.87.
  expect(plan.adjustments.map((row) => [row.days, row.amount])).toEqual([
    [10, -1016.13]
  ]);
});

it("monthlyCharge prorates the month rate by the days of its period, inside one period", () => {
  expect(
    monthlyCharge("2026-10-07", "2026-11-07", "2026-11-20", 1500, DECIMALS)
  ).toEqual(700);
  expect(
    monthlyCharge("2026-10-07", "2026-10-07", "2026-11-06", 1500, DECIMALS)
  ).toEqual(1500);
  expect(() =>
    monthlyCharge("2026-10-07", "2026-10-20", "2026-11-10", 1500, DECIMALS)
  ).toThrow("one billing period");
});

it("billingHorizon: one cycle ahead of today", () => {
  expect(billingHorizon("Monthly", "2026-10-16")).toEqual("2026-11-16");
  expect(billingHorizon("Monthly", "2027-01-31")).toEqual("2027-02-28");
  expect(billingHorizon("Calendar Month", "2026-10-16")).toEqual("2026-11-30");
  expect(billingHorizon("Calendar Month", "2027-01-31")).toEqual("2027-02-28");
  expect(billingHorizon("28 Days", "2026-10-16")).toEqual("2026-11-13");
});

it("a fixed term is generated in full up front, whatever `through` is", () => {
  const plan = generate({
    cycle: "Calendar Month",
    startDate: "2026-10-15",
    endDate: "2026-12-20",
    through: "2026-09-22"
  });
  expect(
    plan.create.map((row) => [row.periodStart, row.periodEnd, row.amount])
  ).toEqual([
    ["2026-10-15", "2026-10-31", 822.58],
    ["2026-11-01", "2026-11-30", 1500],
    ["2026-12-01", "2026-12-20", 967.74]
  ]);
  // Open-ended and not yet started: just the first period.
  const notStarted = generate({ through: "2026-09-22" });
  expect(notStarted.create).toEqual([
    period("2026-10-01", "2026-10-28", 28, 1500, "Month", "2026-10-01")
  ]);
});

it("refuses a return or end before the start, and a malformed date", () => {
  expect(() => generate({ returnedAt: "2026-09-30" })).toThrow("before");
  expect(() => generate({ endDate: "2026-09-30" })).toThrow("before");
  expect(() => generate({ through: "10/01/2026" })).toThrow("YYYY-MM-DD");
  expect(() => generate({ startDate: "2026-02-30" })).toThrow("calendar date");
});

const scoped = (overrides: Partial<ScopedRentalRate>): ScopedRentalRate => ({
  customerId: null,
  customerTypeId: null,
  validFrom: null,
  validTo: null,
  dayRate: null,
  weekRate: null,
  monthRate: 1200,
  ...overrides
});

it("default rates: customer, then customer type, then the item — per frequency", () => {
  const item: RateLadder = { dayRate: 100, weekRate: 500, monthRate: 1500 };
  const forCustomer = scoped({ customerId: "c1", monthRate: 1100 });
  const forType = scoped({
    customerTypeId: "t1",
    weekRate: 450,
    monthRate: 1300
  });
  const args = {
    customerId: "c1",
    customerTypeId: "t1",
    asOf: "2026-10-01",
    item
  };

  // The customer agreed only a month rate: the week rate is the type's and
  // the day rate the item's.
  expect(
    defaultRentalRates({ ...args, scoped: [forType, forCustomer] })
  ).toEqual({
    Day: { rate: 100, source: "Item" },
    Week: { rate: 450, source: "Customer Type" },
    Month: { rate: 1100, source: "Customer" }
  });
  expect(defaultRentalRates({ ...args, scoped: [] })).toEqual({
    Day: { rate: 100, source: "Item" },
    Week: { rate: 500, source: "Item" },
    Month: { rate: 1500, source: "Item" }
  });
  expect(defaultRentalRates({ ...args, scoped: [], item: null })).toEqual({
    Day: null,
    Week: null,
    Month: null
  });
});

it("default rates: a row for another customer or type never applies", () => {
  const none = { Day: null, Week: null, Month: null };
  const result = defaultRentalRates({
    customerId: "c1",
    customerTypeId: "t1",
    asOf: "2026-10-01",
    scoped: [
      scoped({ customerId: "c2", monthRate: 900 }),
      scoped({ customerTypeId: "t2", monthRate: 950 })
    ],
    item: null
  });
  expect(result).toEqual(none);
  // A customer with no type matches no type row.
  expect(
    defaultRentalRates({
      customerId: "c1",
      customerTypeId: null,
      asOf: "2026-10-01",
      scoped: [scoped({ customerTypeId: "t1" })],
      item: null
    })
  ).toEqual(none);
});

it("default rates: a scoped row applies only inside its validity, inclusive", () => {
  const item: RateLadder = { dayRate: null, weekRate: null, monthRate: 1500 };
  const window = scoped({
    customerId: "c1",
    monthRate: 1100,
    validFrom: "2026-10-01",
    validTo: "2026-12-31"
  });
  const at = (asOf: string) =>
    defaultRentalRates({
      customerId: "c1",
      customerTypeId: null,
      asOf,
      scoped: [window],
      item
    }).Month?.source;

  expect(at("2026-09-30")).toEqual("Item");
  expect(at("2026-10-01")).toEqual("Customer");
  expect(at("2026-12-31")).toEqual("Customer");
  expect(at("2027-01-01")).toEqual("Item");
});

/** Calendar Month, Advance, 300 a month from 2026-09-01: Sep is billed, Oct
 *  is Pending, and the daily horizon on 2026-10-05 is 2026-11-30. */
const earlyInvoiceLine = (
  overrides: Partial<Parameters<typeof generatePeriodsForPending>[0]>
) => ({
  cycle: "Calendar Month" as const,
  timing: "Advance" as const,
  rateUnit: "Month" as const,
  rate: 300,
  startDate: "2026-09-01",
  endDate: null,
  returnedAt: null,
  through: billingHorizon("Calendar Month", "2026-10-05"),
  existing: [
    invoiced("2026-09-01", "2026-09-30", 300),
    pending("2026-10-01", "2026-10-31", 300)
  ],
  decimals: DECIMALS,
  minPending: 1,
  ...overrides
});

const starts = (plan: { create: PeriodSpec[] }) =>
  plan.create.map((p) => p.periodStart);

it("generatePeriodsForPending cuts an open-ended line until it holds minPending Pending periods", () => {
  // Oct (Pending) + Nov..Mar (cut now) = 6 Pending periods.
  expect(
    starts(generatePeriodsForPending(earlyInvoiceLine({ minPending: 6 })))
  ).toEqual([
    "2026-11-01",
    "2026-12-01",
    "2027-01-01",
    "2027-02-01",
    "2027-03-01"
  ]);
});

it("generatePeriodsForPending generates a fixed term as it is, whatever minPending is", () => {
  const args = earlyInvoiceLine({ endDate: "2026-12-31", minPending: 6 });
  expect(generatePeriodsForPending(args)).toEqual(
    generateRentalBillingPeriods(args)
  );
  expect(starts(generatePeriodsForPending(args))).toEqual([
    "2026-11-01",
    "2026-12-01"
  ]);
});
