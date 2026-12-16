// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { SCALE_FORMAT } from "@carbon/utils/format";
import { type CalendarDate, parseDate } from "@internationalized/date";
import { z } from "zod";

/**
 * The languages a document prints month names in: those whose letters every
 * document font can draw (`fonts.test.ts`). The fonts have no Cyrillic,
 * Devanagari or East Asian letters.
 */
export const DOCUMENT_LANGUAGES = [
  "en",
  "fr",
  "de",
  "es",
  "it",
  "pl",
  "pt",
  "tr"
] as const;
export type DocumentLanguage = (typeof DOCUMENT_LANGUAGES)[number];

/** The `companySettings.dateFormat` CHECK lists the same values. */
export const DATE_FORMATS = [
  "MMM d, yyyy",
  "d MMM yyyy",
  "dd.MM.yyyy",
  "dd/MM/yyyy",
  "MM/dd/yyyy",
  "yyyy-MM-dd"
] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

/**
 * Each number format and the locale that writes it. The locale also places the
 * currency and percent signs. Czech stands for "1 234,56" because the Nordic
 * locales write a minus sign the built-in PDF fonts lack, French a space they
 * lack, and Polish does not group four digits.
 *
 * The `companySettings.numberFormat` CHECK lists the same values.
 */
const NUMBER_FORMAT_LOCALES = {
  "1,234.56": "en-US",
  "1.234,56": "de-DE",
  "1 234,56": "cs-CZ",
  "1'234.56": "de-CH",
  "12,34,567.89": "en-IN"
} as const;
export type NumberFormat = keyof typeof NUMBER_FORMAT_LOCALES;
export const NUMBER_FORMATS = Object.keys(NUMBER_FORMAT_LOCALES) as [
  NumberFormat,
  ...NumberFormat[]
];

/** How a document writes its dates and numbers. */
export type DocumentFormats = {
  language: DocumentLanguage;
  dateFormat: DateFormat;
  numberFormat: NumberFormat;
};

/** The `companySettings` column defaults. */
export const DEFAULT_DOCUMENT_FORMATS: DocumentFormats = {
  language: "en",
  dateFormat: "MMM d, yyyy",
  numberFormat: "1,234.56"
};

/** What one level sets itself; a missing key follows the level above. */
export const formatOverridesSchema = z.object({
  language: z.enum(DOCUMENT_LANGUAGES).optional(),
  dateFormat: z.enum(DATE_FORMATS).optional(),
  numberFormat: z.enum(NUMBER_FORMATS).optional()
});
export type FormatOverrides = z.infer<typeof formatOverridesSchema>;

const companyFormatsSchema = z.object({
  language: z.enum(DOCUMENT_LANGUAGES).catch(DEFAULT_DOCUMENT_FORMATS.language),
  dateFormat: z.enum(DATE_FORMATS).catch(DEFAULT_DOCUMENT_FORMATS.dateFormat),
  numberFormat: z
    .enum(NUMBER_FORMATS)
    .catch(DEFAULT_DOCUMENT_FORMATS.numberFormat)
});

/** The company's formats from its settings row; a value not known here is the default. */
export function toCompanyFormats(
  settings: {
    language?: string | null;
    dateFormat?: string | null;
    numberFormat?: string | null;
  } | null
): DocumentFormats {
  return companyFormatsSchema.parse(settings ?? {});
}

/**
 * `overrides` on top of the `base` a document's template sets, or undefined
 * when neither sets anything: a template without overrides has no key.
 */
export function mergeFormatOverrides(
  base: FormatOverrides | undefined,
  overrides: FormatOverrides | undefined
): FormatOverrides | undefined {
  const merged = { ...base, ...overrides };
  return Object.values(merged).some((value) => value !== undefined)
    ? merged
    : undefined;
}

/** The formats after one level's overrides. */
export function withFormatOverrides(
  formats: DocumentFormats,
  overrides: FormatOverrides | undefined
): DocumentFormats {
  return {
    language: overrides?.language ?? formats.language,
    dateFormat: overrides?.dateFormat ?? formats.dateFormat,
    numberFormat: overrides?.numberFormat ?? formats.numberFormat
  };
}

/** The locale to give `Intl.NumberFormat` for these formats. */
export function numberLocale({
  numberFormat
}: Pick<DocumentFormats, "numberFormat">): string {
  return NUMBER_FORMAT_LOCALES[numberFormat];
}

/**
 * A quantity as a document prints it. It has no thousands separator, so it
 * never reads as an amount of money.
 */
export function formatDocumentQuantity(
  value: number | null | undefined,
  formats: Pick<DocumentFormats, "numberFormat">
): string {
  if (value == null) return "";
  return new Intl.NumberFormat(numberLocale(formats), {
    ...SCALE_FORMAT,
    useGrouping: false
  }).format(value);
}

const monthFormatters = new Map<DocumentLanguage, Intl.DateTimeFormat>();
function monthFormatter(language: DocumentLanguage): Intl.DateTimeFormat {
  let formatter = monthFormatters.get(language);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(language, {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC"
    });
    monthFormatters.set(language, formatter);
  }
  return formatter;
}

function withMonthName(
  day: CalendarDate,
  language: DocumentLanguage,
  dateFormat: "MMM d, yyyy" | "d MMM yyyy"
): string {
  const formatter = monthFormatter(language);
  const instant = day.toDate("UTC");
  // Every language but English already writes the day first, with its own
  // punctuation ("16. Dez. 2026").
  if (dateFormat === "d MMM yyyy" && language !== "en") {
    return formatter.format(instant);
  }
  const month = formatter
    .formatToParts(instant)
    .find((part) => part.type === "month")?.value;
  return dateFormat === "d MMM yyyy"
    ? `${day.day} ${month} ${day.year}`
    : `${month} ${day.day}, ${day.year}`;
}

/**
 * A date as a document prints it. Takes a date ("2026-12-16") or a timestamp as
 * the database returns it, of which the UTC day prints. Anything else prints as
 * it is.
 */
export function formatDocumentDate(
  value: string | null | undefined,
  { language, dateFormat }: Pick<DocumentFormats, "language" | "dateFormat">
): string {
  if (!value) return "";
  let day: CalendarDate;
  try {
    day = parseDate(value.slice(0, 10));
  } catch {
    return value;
  }
  if (dateFormat === "MMM d, yyyy" || dateFormat === "d MMM yyyy") {
    return withMonthName(day, language, dateFormat);
  }
  const [yyyy, MM, dd] = day.toString().split("-") as [string, string, string];
  switch (dateFormat) {
    case "dd.MM.yyyy":
      return `${dd}.${MM}.${yyyy}`;
    case "dd/MM/yyyy":
      return `${dd}/${MM}/${yyyy}`;
    case "MM/dd/yyyy":
      return `${MM}/${dd}/${yyyy}`;
    case "yyyy-MM-dd":
      return `${yyyy}-${MM}-${dd}`;
  }
}
