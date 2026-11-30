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

it("rateCharge bills whole units of the unit's frequency", () => {
  expect(rateCharge(10, "Week", 500, DECIMALS)).toEqual({
    amount: 1000,
    rateUnitApplied: "Week",
    units: 2
  });
  expect(rateCharge(10, "Day", 100, DECIMALS)).toEqual({
    amount: 1000,
    rateUnitApplied: "Day",
    units: 10
  });
  expect(rateCharge(10, "Month", 1500, DECIMALS)).toEqual({
    amount: 1500,
    rateUnitApplied: "Month",
    units: 1
  });
  expect(rateCharge(29, "Month", 1500, DECIMALS)).toEqual({
    amount: 3000,
    rateUnitApplied: "Month",
    units: 2
  });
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

it("35 days on 28 Days is two periods, each whole units of the unit's frequency", () => {
  // A Monthly unit bills its short last period as a whole month.
  const monthly = generate({ endDate: "2026-11-04" });
  expect(monthly.create).toEqual([
    period("2026-10-01", "2026-10-28", 28, 1500, "Month", "2026-10-01"),
    period("2026-10-29", "2026-11-04", 7, 1500, "Month", "2026-10-29")
  ]);
  expect(monthly.recut).toEqual([]);
  expect(monthly.adjustments).toEqual([]);
  const weekly = generate({ ...WEEKLY, endDate: "2026-11-04" });
  expect(weekly.create).toEqual([
    period("2026-10-01", "2026-10-28", 28, 2000, "Week", "2026-10-01"),
    period("2026-10-29", "2026-11-04", 7, 500, "Week", "2026-10-29")
  ]);
});

it("dueOn is the period start in advance and the period end in arrears", () => {
  const arrears = generate({ endDate: "2026-11-04", timing: "Arrears" });
  expect(arrears.create.map((row) => row.dueOn)).toEqual([
    "2026-10-28",
    "2026-11-04"
  ]);
  const advance = generate({ endDate: "2026-11-04", timing: "Advance" });
  expect(advance.create.map((row) => row.dueOn)).toEqual([
    "2026-10-01",
    "2026-10-29"
  ]);
});

it("a year on rent is thirteen 28-day periods", () => {
  // 52 weeks: 2026-10-01 through 2027-09-29 is 364 days.
  const plan = generate({ endDate: "2027-09-29" });
  expect(plan.create.length).toEqual(13);
  expect(
    plan.create.every((row) => row.days === 28 && row.amount === 1500)
  ).toEqual(true);
  expect(plan.create[12]?.periodStart).toEqual("2027-09-02");
  expect(plan.create[12]?.periodEnd).toEqual("2027-09-29");
  // The 365th day is its own one-day period, billed at the unit's frequency.
  const leapDay = generate({ ...DAILY, endDate: "2027-09-30" });
  expect(leapDay.create.length).toEqual(14);
  expect(leapDay.create[13]).toEqual(
    period("2027-09-30", "2027-09-30", 1, 100, "Day", "2027-09-30")
  );
});

it("a Weekly unit bills two weeks for ten days", () => {
  const plan = generate({ ...WEEKLY, endDate: "2026-10-10" });
  expect(plan.create).toEqual([
    period("2026-10-01", "2026-10-10", 10, 1000, "Week", "2026-10-01")
  ]);
});

it("an early return on a period billed in advance credits the unearned part", () => {
  const plan = generate({
    ...WEEKLY,
    endDate: "2026-10-28",
    returnedAt: "2026-10-03",
    through: "2026-10-03",
    existing: [invoiced("2026-10-01", "2026-10-28", 2000)]
  });
  expect(plan.create).toEqual([]);
  expect(plan.recut).toEqual([]);
  // Three days on a Weekly unit is one week, 500; four weeks, 2,000, were billed.
  expect(plan.adjustments).toEqual([
    {
      periodStart: "2026-10-01",
      periodEnd: "2026-10-28",
      days: 3,
      amount: -1500,
      rateUnitApplied: "Week",
      dueOn: "2026-10-03",
      isAdjustment: true
    }
  ]);
});

it("a month already earned by a long stay yields no credit (the Texada rule)", () => {
  const plan = generate({
    endDate: "2026-10-28",
    returnedAt: "2026-10-20",
    through: "2026-10-20",
    existing: [invoiced("2026-10-01", "2026-10-28", 1500)]
  });
  // Twenty days on a Monthly unit is still the month: nothing to give back.
  expect(plan.adjustments).toEqual([]);
  expect(plan.create).toEqual([]);
  expect(plan.recut).toEqual([]);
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

it("a return recorded after its period was invoiced is credited, Arrears too; a fully used period never is", () => {
  // Back on Oct 3, recorded after the arrears invoice for the whole period:
  // 3 of the 28 days were used, so 2,500 of the 2,800 billed comes back.
  const arrears = generate({
    ...DAILY,
    timing: "Arrears",
    endDate: "2026-10-28",
    returnedAt: "2026-10-03",
    through: "2026-10-03",
    existing: [invoiced("2026-10-01", "2026-10-28", 2800)]
  });
  expect(arrears.adjustments).toEqual([
    expect.objectContaining({
      periodStart: "2026-10-01",
      amount: -2500,
      isAdjustment: true
    })
  ]);
  const twoPeriods = [
    invoiced("2026-10-01", "2026-10-28", 2800),
    invoiced("2026-10-29", "2026-11-04", 700)
  ];
  // Returned on the last day: both periods fully used.
  const fullyUsed = generate({
    ...DAILY,
    endDate: "2026-11-04",
    returnedAt: "2026-11-04",
    through: "2026-11-04",
    existing: twoPeriods
  });
  expect(fullyUsed.adjustments).toEqual([]);
  // Four of the last period's seven days used on a Daily unit: 400 of the
  // 700 billed, so 300 comes back.
  const partlyUsed = generate({
    ...DAILY,
    endDate: "2026-11-04",
    returnedAt: "2026-11-01",
    through: "2026-11-01",
    existing: twoPeriods
  });
  expect(partlyUsed.adjustments).toEqual([
    {
      periodStart: "2026-10-29",
      periodEnd: "2026-11-04",
      days: 4,
      amount: -300,
      rateUnitApplied: "Day",
      dueOn: "2026-11-01",
      isAdjustment: true
    }
  ]);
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

it("existing periods are kept and only the missing ones are created", () => {
  const plan = generate({
    endDate: "2026-11-04",
    existing: [invoiced("2026-10-01", "2026-10-28", 1500)]
  });
  expect(plan.create).toEqual([
    period("2026-10-29", "2026-11-04", 7, 1500, "Month", "2026-10-29")
  ]);
  expect(plan.recut).toEqual([]);
});

it("Calendar Month: a mid-month start is a partial first period, and an open-ended agreement rolls one period ahead", () => {
  const plan = generate({
    cycle: "Calendar Month",
    startDate: "2026-10-15",
    through: "2026-10-20"
  });
  expect(plan.create).toEqual([
    period("2026-10-15", "2026-10-31", 17, 822.58, "Month", "2026-10-15"),
    period("2026-11-01", "2026-11-30", 30, 1500, "Month", "2026-11-01")
  ]);
  // As `through` advances, one more period appears each month.
  const later = generate({
    cycle: "Calendar Month",
    startDate: "2026-10-15",
    through: "2026-11-01",
    existing: [
      pending("2026-10-15", "2026-10-31", 822.58),
      pending("2026-11-01", "2026-11-30", 1500)
    ]
  });
  expect(later.create).toEqual([
    period("2026-12-01", "2026-12-31", 31, 1500, "Month", "2026-12-01")
  ]);
});

it("Calendar Month: a return cuts the final period to the days used", () => {
  const plan = generate({
    cycle: "Calendar Month",
    startDate: "2026-10-15",
    returnedAt: "2027-01-10",
    through: "2027-01-10"
  });
  expect(
    plan.create.map((row) => [
      row.periodStart,
      row.periodEnd,
      row.days,
      row.amount
    ])
  ).toEqual([
    ["2026-10-15", "2026-10-31", 17, 822.58],
    ["2026-11-01", "2026-11-30", 30, 1500],
    ["2026-12-01", "2026-12-31", 31, 1500],
    ["2027-01-01", "2027-01-10", 10, 483.87]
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

it("Calendar Month: an advance-billed month is credited for the unused days", () => {
  const plan = generate({
    cycle: "Calendar Month",
    endDate: "2026-12-31",
    returnedAt: "2026-10-10",
    through: "2026-10-10",
    existing: [invoiced("2026-10-01", "2026-10-31", 1500)]
  });
  expect(plan.adjustments).toEqual([
    {
      periodStart: "2026-10-01",
      periodEnd: "2026-10-31",
      days: 10,
      amount: -1016.13,
      rateUnitApplied: "Month",
      dueOn: "2026-10-10",
      isAdjustment: true
    }
  ]);
});

it("an early-return credit is billed at settlement precision, even against a legacy sub-cent period", () => {
  // A period invoiced before billing rounded to the currency kept 5 digits.
  const plan = generate({
    cycle: "Calendar Month",
    startDate: "2026-10-15",
    returnedAt: "2026-10-20",
    through: "2026-10-20",
    existing: [invoiced("2026-10-15", "2026-10-31", 822.58065)]
  });
  // 822.58065 billed − 290.32 for 6 of October's 31 days.
  expect(plan.adjustments.map((row) => row.amount)).toEqual([-532.26]);
});

it("Calendar Month: a Daily unit bills the days, a Weekly unit the whole weeks", () => {
  const terms = {
    cycle: "Calendar Month",
    startDate: "2026-10-15",
    endDate: "2026-11-30",
    through: "2026-10-15"
  } as const;
  expect(generate({ ...terms, ...DAILY }).create).toEqual([
    period("2026-10-15", "2026-10-31", 17, 1700, "Day", "2026-10-15"),
    period("2026-11-01", "2026-11-30", 30, 3000, "Day", "2026-11-01")
  ]);
  // 17 days is three weeks; November's 30 days are five.
  expect(generate({ ...terms, ...WEEKLY }).create).toEqual([
    period("2026-10-15", "2026-10-31", 17, 1500, "Week", "2026-10-15"),
    period("2026-11-01", "2026-11-30", 30, 2500, "Week", "2026-11-01")
  ]);
});

it("Monthly: periods run from the start day to the day before it, each the month rate", () => {
  const plan = generate({
    cycle: "Monthly",
    startDate: "2026-10-07",
    through: "2026-10-20"
  });
  expect(plan.create).toEqual([
    period("2026-10-07", "2026-11-06", 31, 1500, "Month", "2026-10-07"),
    period("2026-11-07", "2026-12-06", 30, 1500, "Month", "2026-11-07")
  ]);
  // A year is twelve periods, each invoiced on the 7th for the same amount.
  const year = generate({
    cycle: "Monthly",
    startDate: "2026-10-07",
    endDate: "2027-10-06",
    through: "2026-10-07"
  });
  expect(year.create.length).toEqual(12);
  expect(
    year.create.every(
      (row) => row.periodStart.endsWith("-07") && row.amount === 1500
    )
  ).toEqual(true);
  expect(year.create[11]?.periodEnd).toEqual("2027-10-06");
});

it("Monthly: a start on the 31st clamps to a short month and returns to the 31st", () => {
  const plan = generate({
    cycle: "Monthly",
    startDate: "2027-01-31",
    endDate: "2027-04-29",
    through: "2027-01-31"
  });
  // Each start is added from the agreement's start: 31 Jan + 3 months is
  // 30 Apr, so March's period ends on 29 Apr.
  expect(plan.create).toEqual([
    period("2027-01-31", "2027-02-27", 28, 1500, "Month", "2027-01-31"),
    period("2027-02-28", "2027-03-30", 31, 1500, "Month", "2027-02-28"),
    period("2027-03-31", "2027-04-29", 30, 1500, "Month", "2027-03-31")
  ]);
});

it("Monthly: dueOn is the period end in arrears", () => {
  const plan = generate({
    cycle: "Monthly",
    timing: "Arrears",
    startDate: "2026-10-07",
    endDate: "2026-12-06",
    through: "2026-10-07"
  });
  expect(plan.create.map((row) => row.dueOn)).toEqual([
    "2026-11-06",
    "2026-12-06"
  ]);
});

it("Monthly: a part period is the month rate by the days of the period it belongs to", () => {
  // 7 Nov – 6 Dec is 30 days; a return on 20 Nov used 14 of them.
  const returned = generate({
    cycle: "Monthly",
    startDate: "2026-10-07",
    returnedAt: "2026-11-20",
    through: "2026-11-20"
  });
  expect(returned.create).toEqual([
    period("2026-10-07", "2026-11-06", 31, 1500, "Month", "2026-10-07"),
    period("2026-11-07", "2026-11-20", 14, 700, "Month", "2026-11-07")
  ]);
  // A mid-period end date is a hard cut: the holdover runs to the next
  // anniversary, and the two halves add up to the month.
  const holdover = generate({
    cycle: "Monthly",
    startDate: "2026-10-07",
    endDate: "2026-11-20",
    through: "2026-11-25"
  });
  expect(
    holdover.create.map((row) => [row.periodStart, row.periodEnd, row.amount])
  ).toEqual([
    ["2026-10-07", "2026-11-06", 1500],
    ["2026-11-07", "2026-11-20", 700],
    ["2026-11-21", "2026-12-06", 800]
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

it("Monthly: a Daily unit bills the days, a Weekly unit the whole weeks", () => {
  const terms = {
    cycle: "Monthly",
    startDate: "2026-10-07",
    endDate: "2026-12-06",
    through: "2026-10-07"
  } as const;
  expect(generate({ ...terms, ...DAILY }).create).toEqual([
    period("2026-10-07", "2026-11-06", 31, 3100, "Day", "2026-10-07"),
    period("2026-11-07", "2026-12-06", 30, 3000, "Day", "2026-11-07")
  ]);
  expect(generate({ ...terms, ...WEEKLY }).create).toEqual([
    period("2026-10-07", "2026-11-06", 31, 2500, "Week", "2026-10-07"),
    period("2026-11-07", "2026-12-06", 30, 2500, "Week", "2026-11-07")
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

it("default rates: an expired customer rate falls through to the type", () => {
  const result = defaultRentalRates({
    customerId: "c1",
    customerTypeId: "t1",
    asOf: "2026-10-01",
    scoped: [
      scoped({ customerId: "c1", monthRate: 1100, validTo: "2026-09-30" }),
      scoped({ customerTypeId: "t1", monthRate: 1300 })
    ],
    item: null
  });
  expect(result.Month).toEqual({ rate: 1300, source: "Customer Type" });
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

it("generatePeriodsForPending cuts no more than the daily horizon when it already holds minPending", () => {
  const args = earlyInvoiceLine({ minPending: 1 });
  expect(starts(generatePeriodsForPending(args))).toEqual([
    "2026-11-01",
    "2026-12-01"
  ]);
  expect(starts(generateRentalBillingPeriods(args))).toEqual([
    "2026-11-01",
    "2026-12-01"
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
