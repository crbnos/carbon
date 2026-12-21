// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  expandTwoDigitYear,
  isDateInYearRange,
  formatDateTimeInZone,
  formatPreciseDuration,
  formatRelativeCalendarDays,
  formatTimeOfDay,
  getTimeZoneOffsetLabel,
  parseTypedTime
} from "./date";

describe("formatRelativeCalendarDays", () => {
  it("uses natural words for the near cases", () => {
    expect(
      formatRelativeCalendarDays("2026-08-06", "2026-08-06", "en-US")
    ).toBe("today");
    expect(
      formatRelativeCalendarDays("2026-08-07", "2026-08-06", "en-US")
    ).toBe("tomorrow");
    expect(
      formatRelativeCalendarDays("2026-08-05", "2026-08-06", "en-US")
    ).toBe("yesterday");
  });

  it("switches to months and years for distant dates", () => {
    expect(
      formatRelativeCalendarDays("2026-11-10", "2026-08-06", "en-US")
    ).toBe("in 3 months");
    // 589 days back — never "589 days ago"
    expect(
      formatRelativeCalendarDays("2024-12-25", "2026-08-06", "en-US")
    ).toBe("2 years ago");
    expect(
      formatRelativeCalendarDays("2025-09-06", "2026-08-06", "en-US")
    ).toBe("11 months ago");
  });

  it("echoes garbage input", () => {
    expect(formatRelativeCalendarDays("nope", "2026-08-06", "en-US")).toBe(
      "nope"
    );
  });
});

describe("formatTimeOfDay", () => {
  it("returns empty for empty input and echoes garbage", () => {
    expect(formatTimeOfDay("")).toBe("");
    expect(formatTimeOfDay(null)).toBe("");
    expect(formatTimeOfDay("not-a-time", "en-US")).toBe("not-a-time");
  });

  // Opt-in: a field where a dropped AM/PM would be a wrong meeting reads "15:30".
  it("forces a 24-hour clock when asked", () => {
    expect(formatTimeOfDay("15:30:00", "en-US", true)).toBe("15:30");
    expect(formatTimeOfDay("08:00:00", "en-US", true)).toBe("08:00");
    expect(formatTimeOfDay("00:00", "en-US", true)).toBe("00:00");
    expect(formatTimeOfDay("12:00", "en-US", true)).toBe("12:00");
    expect(formatTimeOfDay("23:59", "en-US", true)).toBe("23:59");
    // Unchanged without the flag.
    expect(formatTimeOfDay("15:30:00", "en-US")).toBe("3:30 PM");
  });
});

describe("formatDateTimeInZone", () => {
  it("crosses the date line when the zone demands it", () => {
    expect(
      formatDateTimeInZone("2026-08-05T20:00:00Z", "Pacific/Auckland", "en-US")
    ).toContain("Aug 6, 2026");
  });

  it("returns empty string for empty input and the raw string on garbage", () => {
    expect(formatDateTimeInZone("", "UTC")).toBe("");
    expect(formatDateTimeInZone("not-a-date", "UTC")).toBe("not-a-date");
  });
});

describe("getTimeZoneOffsetLabel", () => {
  it("is DST-correct at the instant, not today", () => {
    // Chicago is CDT (-5) in July, CST (-6) in January
    expect(
      getTimeZoneOffsetLabel("2026-07-01T12:00:00Z", "America/Chicago")
    ).toBe("GMT-5");
    expect(
      getTimeZoneOffsetLabel("2026-01-01T12:00:00Z", "America/Chicago")
    ).toBe("GMT-6");
  });

  it("falls back to the zone name on garbage input", () => {
    expect(getTimeZoneOffsetLabel("garbage", "Asia/Kolkata")).toBe(
      "Asia/Kolkata"
    );
  });
});

describe("formatPreciseDuration", () => {
  const now = Date.parse("2026-08-05T20:39:16Z");

  it("drops seconds once the span exceeds a minute", () => {
    const { text, direction } = formatPreciseDuration(
      "2026-08-05T17:21:39Z",
      "en-US",
      now
    );
    expect(direction).toBe("past");
    expect(text).toBe("3 hours, 17 minutes");
  });

  it("skips zero-valued middle units", () => {
    const { text } = formatPreciseDuration(
      "2026-08-04T20:34:16Z", // 1 day, 0 hours, 5 minutes ago
      "en-US",
      now
    );
    expect(text).toBe("1 day, 5 minutes");
  });

  it("caps at three units for long spans", () => {
    const { text } = formatPreciseDuration(
      "2024-06-01T10:00:00Z",
      "en-US",
      now
    );
    // in 365-day years and 30-day months
    expect(text).toBe("2 years, 2 months, 5 days");
  });

  it("reports future direction", () => {
    const { text, direction } = formatPreciseDuration(
      "2026-08-05T20:39:26Z",
      "en-US",
      now
    );
    expect(direction).toBe("future");
    expect(text).toBe("10 seconds");
  });
});

describe("parseTypedTime", () => {
  const hhmm = (input: string) => {
    const time = parseTypedTime(input);
    return time ? `${time.hour}:${String(time.minute).padStart(2, "0")}` : null;
  };

  it("reads an am/pm marker however it is written", () => {
    expect(hhmm("3p")).toBe("15:00");
    expect(hhmm("3pm")).toBe("15:00");
    expect(hhmm("3 pm")).toBe("15:00");
    expect(hhmm("3 p.m.")).toBe("15:00");
    expect(hhmm("3PM")).toBe("15:00");
    expect(hhmm("3am")).toBe("3:00");
  });

  // Midnight and noon are where 12-hour clocks are most often gotten wrong.
  it("handles the 12 o'clock hours", () => {
    expect(hhmm("12am")).toBe("0:00");
    expect(hhmm("12pm")).toBe("12:00");
    expect(hhmm("12:30am")).toBe("0:30");
    expect(hhmm("12:30pm")).toBe("12:30");
  });

  it("reads separated and packed digits", () => {
    expect(hhmm("3:07")).toBe("3:07");
    expect(hhmm("3.07")).toBe("3:07");
    expect(hhmm("15:30")).toBe("15:30");
    expect(hhmm("1530")).toBe("15:30");
    expect(hhmm("930")).toBe("9:30");
    expect(hhmm("3:07pm")).toBe("15:07");
  });

  it("ignores surrounding whitespace", () => {
    expect(hhmm("  3:07 pm  ")).toBe("15:07");
  });

  // Refused, never clamped: a silently corrected time is a wrong meeting.
  it("refuses what is not a time", () => {
    expect(parseTypedTime("25:00")).toBeNull();
    expect(parseTypedTime("3:75")).toBeNull();
    expect(parseTypedTime("24:00")).toBeNull();
    expect(parseTypedTime("13pm")).toBeNull();
    expect(parseTypedTime("0pm")).toBeNull();
    expect(parseTypedTime("abc")).toBeNull();
    expect(parseTypedTime("")).toBeNull();
    expect(parseTypedTime("   ")).toBeNull();
    expect(parseTypedTime("3:")).toBeNull();
    expect(parseTypedTime("12345")).toBeNull();
    // One minute digit is ambiguous (3:05 or 3:30?), so it is not guessed.
    expect(parseTypedTime("3.5")).toBeNull();
    expect(parseTypedTime("3:5")).toBeNull();
  });
});

describe("expandTwoDigitYear", () => {
  it("reads two digits as the year within 80 years before and 20 after", () => {
    expect(expandTwoDigitYear(25, 2026)).toBe(2025);
    expect(expandTwoDigitYear(98, 2026)).toBe(1998);
    expect(expandTwoDigitYear(0, 2026)).toBe(2000);
    expect(expandTwoDigitYear(5, 2026)).toBe(2005);
  });

  it("splits the century at the window's first year", () => {
    expect(expandTwoDigitYear(45, 2026)).toBe(2045);
    expect(expandTwoDigitYear(46, 2026)).toBe(1946);
    expect(expandTwoDigitYear(9, 2090)).toBe(2109);
    expect(expandTwoDigitYear(10, 2090)).toBe(2010);
  });

  it("returns a year of three or more digits as typed", () => {
    expect(expandTwoDigitYear(100, 2026)).toBe(100);
    expect(expandTwoDigitYear(202, 2026)).toBe(202);
    expect(expandTwoDigitYear(2025, 2026)).toBe(2025);
  });
});

describe("isDateInYearRange", () => {
  it("refuses a year cut short or typed a century out", () => {
    expect(isDateInYearRange("0202-01-01")).toBe(false);
    expect(isDateInYearRange("1899-12-31")).toBe(false);
    expect(isDateInYearRange("2205-01-01")).toBe(false);
  });

  it("accepts the range's first and last days, and a timestamp's date part", () => {
    expect(isDateInYearRange("1900-01-01")).toBe(true);
    expect(isDateInYearRange("2199-12-31")).toBe(true);
    expect(isDateInYearRange("2026-12-18T00:00:00.000Z")).toBe(true);
  });

  it("leaves an empty value and a non-date to the field's own checks", () => {
    expect(isDateInYearRange(undefined)).toBe(true);
    expect(isDateInYearRange("")).toBe(true);
    expect(isDateInYearRange("next week")).toBe(true);
  });
});
