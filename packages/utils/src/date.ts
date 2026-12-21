// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { CalendarDateTime } from "@internationalized/date";
import {
  getLocalTimeZone,
  parseAbsolute,
  parseDate,
  parseTime,
  Time,
  toCalendarDateTime,
  toZoned
} from "@internationalized/date";

const DEFAULT_LOCALE = "en-US";

const DIVISIONS: { amount: number; name: Intl.RelativeTimeFormatUnit }[] = [
  { amount: 60, name: "seconds" },
  { amount: 60, name: "minutes" },
  { amount: 24, name: "hours" },
  { amount: 7, name: "days" },
  { amount: 4.34524, name: "weeks" },
  { amount: 12, name: "months" },
  { amount: Number.POSITIVE_INFINITY, name: "years" }
];

const defaultFormatOptions: Intl.DateTimeFormatOptions = {
  dateStyle: "medium",
  timeZone: getLocalTimeZone()
};

// `Intl.DateTimeFormat` / `Intl.RelativeTimeFormat` constructors are
// expensive (locale data lookup + ICU init). These caches reuse the
// formatter for the default-options call sites — `formatDate(d)` in tables
// and `formatTimeAgo(t)` in feeds run thousands of times per render.
// Custom-options calls fall through to a fresh formatter to avoid hashing
// the options bag.
const defaultDateFormatters = new Map<string, Intl.DateTimeFormat>();
function getDefaultDateFormatter(locale: string): Intl.DateTimeFormat {
  let f = defaultDateFormatters.get(locale);
  if (f === undefined) {
    f = new Intl.DateTimeFormat(locale, defaultFormatOptions);
    defaultDateFormatters.set(locale, f);
  }
  return f;
}

const relativeFormatters = new Map<string, Intl.RelativeTimeFormat>();
function getRelativeFormatter(locale: string): Intl.RelativeTimeFormat {
  let f = relativeFormatters.get(locale);
  if (f === undefined) {
    f = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    relativeFormatters.set(locale, f);
  }
  return f;
}

/** Milliseconds per hour/day — for arithmetic on absolute epoch instants. */
export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

export function convertDateStringToIsoString(dateString: string) {
  return new Date(dateString).toISOString();
}

export function formatDate(
  dateString?: string | null,
  options?: Intl.DateTimeFormatOptions,
  locale?: string
) {
  if (!dateString) return "";
  const _locale = locale || DEFAULT_LOCALE;
  const formatter = options
    ? new Intl.DateTimeFormat(_locale, options)
    : getDefaultDateFormatter(_locale);
  try {
    const _dateString = toZoned(
      parseDate(dateString),
      getLocalTimeZone()
    ).toAbsoluteString();

    // @ts-expect-error
    const date = parseAbsolute(_dateString);

    return formatter.format(date.toDate());
  } catch {
    try {
      const date = new Date(dateString);
      return formatter.format(date);
    } catch {
      return dateString;
    }
  }
}

export function formatDateTime(isoString: string, locale?: string) {
  return formatDate(
    isoString,
    { dateStyle: "short", timeStyle: "short" },
    locale
  );
}

/** A stored UTC instant as a wall-clock value in the browser's zone — what a `DateTimePicker` edits. */
export function toLocalDateTime(isoString: string) {
  return toCalendarDateTime(parseAbsolute(isoString, getLocalTimeZone()));
}

/** A `DateTimePicker`'s wall-clock value (browser zone) back to a UTC instant string. */
export function fromLocalDateTime(value: CalendarDateTime) {
  return toZoned(value, getLocalTimeZone()).toAbsoluteString();
}

export function formatRelativeTime(isoString: string, locale?: string) {
  if (new Date(isoString).getTime() > new Date().getTime()) {
    return formatTimeFromNow(isoString, locale);
  } else {
    return formatTimeAgo(isoString, locale);
  }
}

export function formatTimeAgo(isoString: string, locale?: string) {
  const relativeFormatter = getRelativeFormatter(locale || DEFAULT_LOCALE);
  let duration = (new Date(isoString).getTime() - Date.now()) / 1000;

  const len = DIVISIONS.length;
  for (let i = 0; i < len; i++) {
    const division = DIVISIONS[i]!;
    if (Math.abs(duration) < division.amount) {
      return relativeFormatter.format(Math.round(duration), division.name);
    }
    duration /= division.amount;
  }
  return "";
}

export function formatTimeFromNow(isoString: string, locale?: string) {
  const relativeFormatter = getRelativeFormatter(locale || DEFAULT_LOCALE);
  let duration = (Date.now() - new Date(isoString).getTime()) / 1000;

  const len = DIVISIONS.length;
  for (let i = 0; i < len; i++) {
    const division = DIVISIONS[i]!;
    if (Math.abs(duration) < division.amount) {
      return relativeFormatter.format(Math.round(-1 * duration), division.name);
    }
    duration /= division.amount;
  }
  return "";
}

export function getDateNYearsAgo(n: number) {
  const date = new Date();
  date.setFullYear(date.getFullYear() - n);
  return date;
}

export function formatDateTimeInZone(
  isoString: string,
  timeZone: string,
  locale?: string,
  options?: Intl.DateTimeFormatOptions
) {
  if (!isoString) return "";
  try {
    const instant = parseAbsolute(isoString, timeZone);
    return new Intl.DateTimeFormat(locale || DEFAULT_LOCALE, {
      dateStyle: "medium",
      timeStyle: "medium",
      ...options,
      timeZone
    }).format(instant.toDate());
  } catch {
    return isoString;
  }
}

/** DST-correct because the offset is resolved at the instant, not "today" */
export function getTimeZoneOffsetLabel(isoString: string, timeZone: string) {
  try {
    const instant = parseAbsolute(isoString, timeZone);
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "shortOffset"
    }).formatToParts(instant.toDate());
    return parts.find((p) => p.type === "timeZoneName")?.value ?? timeZone;
  } catch {
    return timeZone;
  }
}

/**
 * Relative distance between two `YYYY-MM-DD` calendar days, in the most
 * humane unit: exact days near the present ("in 8 days", with "today"/
 * "tomorrow"/"yesterday"), months beyond ~a month, years beyond ~a year —
 * never "589 days ago". The caller supplies `todayString` on whichever
 * calendar the date belongs to (company/location), so the flip happens at
 * business midnight.
 */
export function formatRelativeCalendarDays(
  dateString: string,
  todayString: string,
  locale?: string
) {
  try {
    const days = Math.round(
      (parseDate(dateString).toDate("UTC").getTime() -
        parseDate(todayString).toDate("UTC").getTime()) /
        86400000
    );
    const formatter = getRelativeFormatter(locale || DEFAULT_LOCALE);
    if (Math.abs(days) < 30) return formatter.format(days, "days");
    if (Math.abs(days) < 365)
      return formatter.format(Math.round(days / 30.44), "months");
    return formatter.format(Math.round(days / 365.25), "years");
  } catch {
    return dateString;
  }
}

/**
 * Format a bare wall-clock time (`"HH:MM"` / `"HH:MM:SS"`, e.g. a shift start)
 * as a localized short time ("8:00 AM"). These carry no date or timezone, so
 * there is nothing to convert — the value is anchored to a fixed UTC instant
 * purely so `Intl` can format it, and formatted back in UTC to avoid any shift.
 */
export function formatTimeOfDay(
  value?: string | null,
  locale?: string,
  /** Force a 24-hour clock ("15:30") regardless of what the locale prefers.
   * For fields where an unambiguous wall clock matters more than local habit —
   * an en-US locale would otherwise render "3:30 PM". */
  hour24?: boolean
) {
  if (!value) return "";
  try {
    const t = parseTime(value);
    const anchor = new Date(Date.UTC(2000, 0, 1, t.hour, t.minute, t.second));
    return new Intl.DateTimeFormat(locale || DEFAULT_LOCALE, {
      hour: hour24 ? "2-digit" : "numeric",
      minute: "2-digit",
      timeZone: "UTC",
      ...(hour24 ? { hourCycle: "h23" } : {})
    }).format(anchor);
  } catch {
    return value;
  }
}

const PRECISE_DIVISIONS: { seconds: number; unit: string }[] = [
  { seconds: 31536000, unit: "year" },
  { seconds: 2592000, unit: "month" },
  { seconds: 86400, unit: "day" },
  { seconds: 3600, unit: "hour" },
  { seconds: 60, unit: "minute" },
  { seconds: 1, unit: "second" }
];

export function formatPreciseDuration(
  isoString: string,
  locale?: string,
  nowMs?: number
): { text: string; direction: "past" | "future" } {
  const _locale = locale || DEFAULT_LOCALE;
  const diffMs = new Date(isoString).getTime() - (nowMs ?? Date.now());
  const direction = diffMs > 0 ? "future" : "past";
  let remaining = Math.floor(Math.abs(diffMs) / 1000);

  const segments: string[] = [];
  for (const { seconds, unit } of PRECISE_DIVISIONS) {
    if (segments.length >= 3) break;
    const count = Math.floor(remaining / seconds);
    remaining -= count * seconds;
    // Seconds only matter when the moment is under a minute away — beyond
    // that they're noise ("21 minutes, 2 seconds ago").
    if (unit === "second" ? segments.length === 0 : count > 0) {
      segments.push(
        new Intl.NumberFormat(_locale, {
          style: "unit",
          unit,
          unitDisplay: "long"
        }).format(count)
      );
    }
  }

  const text = new Intl.ListFormat(_locale, {
    style: "long",
    type: "unit"
  }).format(segments);
  return { text, direction };
}

/**
 * A time a person typed, read leniently. Returns a `Time`, or `null` when the
 * text is not a time at all — the caller reverts rather than storing a guess.
 *
 * Deliberately generous about what it accepts, because the whole point is that
 * someone can type rather than tab through segments: `3`, `3p`, `3 pm`, `3:07pm`,
 * `15:30`, `1530` and `9.45` all land. It is strict about what it REJECTS —
 * `25:00`, `3:75` and `abc` are null, never silently clamped, since a clamped
 * time is a wrong meeting nobody notices. Minutes after a separator take two
 * digits: `3.5` could mean 3:05 or 3:30, so it is refused rather than guessed.
 *
 * 12-hour is inferred only from an explicit am/pm marker. A bare `3` is 03:00,
 * matching what the ISO-ish text says; `3p` is what a person types for 3 PM.
 */
export function parseTypedTime(input: string): Time | null {
  const text = input.trim().toLowerCase();
  if (!text) return null;

  // The am/pm marker may be attached ("3pm"), spaced ("3 pm") or dotted ("3 p.m.").
  // Captured as its own group so the hour digits are never eaten with it.
  const meridiem = /^(.*?)\s*([ap])\.?\s*m?\.?$/.exec(text);
  const marker = meridiem?.[2];
  const body = (meridiem ? meridiem[1]! : text).replace(/[.\s]+$/, "").trim();
  if (!body) return null;

  let hour: number;
  let minute = 0;

  // "3:07" / "3.07" / "3 07" — an explicit separator, then two minute digits.
  const separated = /^(\d{1,2})[:.\s](\d{2})$/.exec(body);
  // "1530" / "930" — a bare digit run, read from the right so "930" is 9:30.
  const packed = /^(\d{3,4})$/.exec(body);
  const bare = /^(\d{1,2})$/.exec(body);

  if (separated) {
    hour = Number(separated[1]);
    minute = Number(separated[2]);
  } else if (packed) {
    const digits = packed[1]!;
    hour = Number(digits.slice(0, digits.length - 2));
    minute = Number(digits.slice(-2));
  } else if (bare) {
    hour = Number(bare[1]);
  } else {
    return null;
  }

  if (minute > 59) return null;

  if (marker) {
    // A 12-hour clock has no hour 0 and no hour 13+: "0pm" and "13pm" are typos,
    // not times, so they are refused rather than wrapped into something plausible.
    if (hour < 1 || hour > 12) return null;
    if (marker === "p" && hour !== 12) hour += 12;
    if (marker === "a" && hour === 12) hour = 0;
  }

  if (hour > 23) return null;
  return new Time(hour, minute);
}

/**
 * The year a person meant by typing one or two digits, by the CLDR rule: the
 * year ending in those digits within the 100 years that start 80 years before
 * `currentYear`. In 2026, `25` is 2025 and `98` is 1998. A year of three or
 * more digits is returned as typed: `202` may be a slip for 2025 or 2026, and
 * no rule can tell which.
 */
export function expandTwoDigitYear(year: number, currentYear: number): number {
  if (!Number.isInteger(year) || year < 0 || year > 99) return year;
  const windowStart = currentYear - 80;
  const expanded = windowStart - (windowStart % 100) + year;
  return expanded < windowStart ? expanded + 100 : expanded;
}

/** The years a date field accepts: the first ledger year to well past any plan. */
export const DATE_YEAR_RANGE = { min: 1900, max: 2199 } as const;

/** What a date field says when its year is outside `DATE_YEAR_RANGE`. */
export const dateYearRangeMessage = `Enter a year from ${DATE_YEAR_RANGE.min} to ${DATE_YEAR_RANGE.max}`;

/**
 * Whether a `YYYY-MM-DD` date, or the date part of a timestamp, has a year in
 * `DATE_YEAR_RANGE`. An empty value passes, so an optional field stays
 * optional, and so does one that is not a date, for the field's own format
 * check to refuse.
 */
export function isDateInYearRange(value: string | null | undefined): boolean {
  const year = /^(\d{4,})-\d{2}-\d{2}/.exec(value ?? "")?.[1];
  if (!year) return true;
  return (
    Number(year) >= DATE_YEAR_RANGE.min && Number(year) <= DATE_YEAR_RANGE.max
  );
}
