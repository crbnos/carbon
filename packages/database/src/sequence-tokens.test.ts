// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { CalendarDateTime, parseDate, toZoned } from "@internationalized/date";
import { describe, expect, it } from "vitest";
import {
  asWeekNumbering,
  interpolateSequenceDate,
  interpolateSequenceFormat,
  type WeekNumbering
} from "./sequence-tokens.ts";

const at = (date: string, hour = 13, second = 9) => {
  const { year, month, day } = parseDate(date);
  return toZoned(
    new CalendarDateTime(year, month, day, hour, 5, second),
    "UTC"
  );
};

const format = (
  value: string,
  date: string,
  weekNumbering: WeekNumbering = "iso"
) => interpolateSequenceDate(value, { at: at(date), weekNumbering });

// With a month or a day, the year is the calendar year; without, the week's.

describe("interpolateSequenceDate", () => {
  // Every day around a new year where the calendar year and the ISO week's
  // year disagree, the US week 54, and a day where every system agrees.
  it.each([
    ["2024-12-30", "Mon", "2501", "2453"],
    ["2024-12-31", "Tue", "2501", "2453"],
    ["2025-12-29", "Mon", "2601", "2553"],
    ["2026-12-27", "Sun", "2652", "2653"],
    ["2026-12-31", "Thu", "2653", "2653"],
    ["2027-01-01", "Fri", "2653", "2701"],
    ["2027-01-02", "Sat", "2653", "2701"],
    ["2027-01-03", "Sun", "2653", "2702"],
    ["2027-01-04", "Mon", "2701", "2702"],
    ["2028-01-01", "Sat", "2752", "2801"],
    ["2028-12-31", "Sun", "2852", "2854"],
    ["2021-01-03", "Sun", "2053", "2102"],
    ["2026-11-18", "Wed", "2647", "2647"]
  ])("%s (%s): %{yy}%{ww} is %s (ISO 8601), %s (US)", (date, _day, iso, us) => {
    expect(format("%{yy}%{ww}", date, "iso")).toBe(iso);
    expect(format("%{yy}%{ww}", date, "us")).toBe(us);
  });

  it("leaves text and unknown tokens as written", () => {
    expect(format("SO-", "2027-01-01")).toBe("SO-");
    expect(format("%{location}-%{yy}", "2027-01-01")).toBe("%{location}-27");
    expect(interpolateSequenceDate(null)).toBe("");
    expect(interpolateSequenceDate("")).toBe("");
  });
});

describe("interpolateSequenceFormat", () => {
  it("takes the year from the whole format", () => {
    const options = { at: at("2027-01-01") };
    // The week in the suffix makes the prefix's year the week's.
    expect(interpolateSequenceFormat("SN%{yy}-", "-W%{ww}", options)).toEqual({
      prefix: "SN26-",
      suffix: "-W53"
    });
    // A day in the prefix keeps the suffix's year the calendar year.
    expect(
      interpolateSequenceFormat("%{dd}-", "-%{yyyy}W%{ww}", options)
    ).toEqual({ prefix: "01-", suffix: "-2027W53" });
    expect(interpolateSequenceFormat(null, undefined, options)).toEqual({
      prefix: "",
      suffix: ""
    });
  });
});

describe("asWeekNumbering", () => {
  it("reads a stored value, and anything else as ISO 8601", () => {
    expect(asWeekNumbering("us")).toBe("us");
    expect(asWeekNumbering("iso")).toBe("iso");
    expect(asWeekNumbering("ISO 8601")).toBe("iso");
    expect(asWeekNumbering(null)).toBe("iso");
  });
});
