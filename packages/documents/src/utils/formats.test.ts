// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { formatPercent } from "@carbon/utils/format";
import { describe, expect, it } from "vitest";
import {
  DATE_FORMATS,
  DEFAULT_DOCUMENT_FORMATS,
  type DocumentFormats,
  formatDocumentDate,
  formatDocumentQuantity,
  NUMBER_FORMATS,
  numberLocale,
  toCompanyFormats,
  withFormatOverrides
} from "./formats";
import { getMoneyFormatter } from "./shared";

const formats = (overrides: Partial<DocumentFormats> = {}) => ({
  ...DEFAULT_DOCUMENT_FORMATS,
  ...overrides
});

describe("formatDocumentDate", () => {
  it("prints each date format", () => {
    expect(
      DATE_FORMATS.map((dateFormat) =>
        formatDocumentDate("2026-12-06", formats({ dateFormat }))
      )
    ).toEqual([
      "Dec 6, 2026",
      "6 Dec 2026",
      "06.12.2026",
      "06/12/2026",
      "12/06/2026",
      "2026-12-06"
    ]);
  });

  it("writes the month in the language, whatever the order", () => {
    const german = formats({ language: "de", dateFormat: "d MMM yyyy" });
    expect(formatDocumentDate("2026-12-16", german)).toBe("16. Dez. 2026");
    expect(
      formatDocumentDate("2026-05-16", {
        ...german,
        dateFormat: "MMM d, yyyy"
      })
    ).toBe("Mai 16, 2026");
  });

  it("prints a numeric date the same in every language", () => {
    expect(
      formatDocumentDate(
        "2026-12-16",
        formats({ language: "pl", dateFormat: "dd.MM.yyyy" })
      )
    ).toBe("16.12.2026");
  });

  it("prints the UTC day of a timestamp", () => {
    expect(
      formatDocumentDate("2026-12-16T23:30:00.123456+00:00", formats())
    ).toBe("Dec 16, 2026");
  });

  it("prints nothing for no date, and a value that is not a date as it is", () => {
    expect(formatDocumentDate(null, formats())).toBe("");
    expect(formatDocumentDate("", formats())).toBe("");
    expect(formatDocumentDate("On request", formats())).toBe("On request");
  });
});

describe("number formats", () => {
  // Each option is named by what it prints, but with no-break spaces.
  const plain = (text: string) => text.replaceAll(" ", " ");
  const money = (
    value: number,
    numberFormat: DocumentFormats["numberFormat"]
  ) => plain(getMoneyFormatter(formats({ numberFormat }), 2).format(value));

  it("prints each format as it is named", () => {
    for (const numberFormat of NUMBER_FORMATS) {
      const value = numberFormat === "12,34,567.89" ? 1234567.89 : 1234.56;
      expect(money(value, numberFormat)).toBe(numberFormat);
    }
  });

  it("writes a minus sign every PDF font has", () => {
    for (const numberFormat of NUMBER_FORMATS) {
      expect(money(-1234.56, numberFormat)).toMatch(/^-\d/);
    }
  });

  it("decides the decimal sign of a percent", () => {
    const percent = (numberFormat: DocumentFormats["numberFormat"]) =>
      plain(formatPercent(0.0625, numberLocale({ numberFormat })));
    expect(percent("1,234.56")).toBe("6.25%");
    expect(percent("1 234,56")).toBe("6,25 %");
  });
});

describe("withFormatOverrides", () => {
  const company = formats({
    language: "de",
    dateFormat: "dd.MM.yyyy",
    numberFormat: "1.234,56"
  });

  it("follows the level above for each key that is not set", () => {
    expect(withFormatOverrides(company, undefined)).toEqual(company);
    expect(withFormatOverrides(company, { language: "en" })).toEqual({
      ...company,
      language: "en"
    });
    expect(withFormatOverrides(company, { dateFormat: undefined })).toEqual(
      company
    );
  });
});

describe("formatDocumentQuantity", () => {
  it("follows the decimal sign, and has no thousands sign in any format", () => {
    expect(
      NUMBER_FORMATS.map((numberFormat) => [
        formatDocumentQuantity(1250.5, { numberFormat }),
        formatDocumentQuantity(100000, { numberFormat })
      ])
    ).toEqual([
      ["1250.5", "100000"],
      ["1250,5", "100000"],
      ["1250,5", "100000"],
      ["1250.5", "100000"],
      ["1250.5", "100000"]
    ]);
  });

  it("prints nothing for no quantity, and a zero for zero", () => {
    expect(formatDocumentQuantity(null, formats())).toBe("");
    expect(formatDocumentQuantity(undefined, formats())).toBe("");
    expect(formatDocumentQuantity(0, formats())).toBe("0");
  });
});

describe("toCompanyFormats", () => {
  it("reads the settings row, with the default for a value it does not know", () => {
    expect(
      toCompanyFormats({
        language: "ja",
        dateFormat: "dd/MM/yyyy",
        numberFormat: "1.234,56"
      })
    ).toEqual({
      language: "en",
      dateFormat: "dd/MM/yyyy",
      numberFormat: "1.234,56"
    });
    expect(toCompanyFormats(null)).toEqual(DEFAULT_DOCUMENT_FORMATS);
  });
});
