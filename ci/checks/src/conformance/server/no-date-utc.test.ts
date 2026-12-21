// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { noDateUtc } from "./no-date-utc";

const lines = (contents: string, file = "a.models.ts") =>
  noDateUtc.scan(file, contents).map(({ line }) => line);

describe("no-date-utc", () => {
  it("no-date-utc flags days-in-month computed with Date.UTC, as the ablation's agents wrote it", () => {
    expect(
      lines(`export function isReportDate(value: string) {
  const [y, m, d] = value.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d >= 1 && d <= daysInMonth && y >= 1900;
}`)
    ).toEqual([3]);
  });

  it("passes instants: Date.parse, new Date(iso) and Date.now()", () => {
    expect(
      lines(`const ms = Date.parse(event.startTime) - Date.now();
const at = new Date(row.createdAt).getTime();`)
    ).toEqual([]);
  });

  it("passes @internationalized/date and test files", () => {
    expect(
      lines(`import { parseDate } from "@internationalized/date";
const day = parseDate(value);`)
    ).toEqual([]);
    expect(
      lines("const d = new Date(Date.UTC(2026, 1, 1));", "a.test.ts")
    ).toEqual([]);
  });

  it("passes a UTC method on another object", () => {
    expect(lines("const t = moment.UTC(2026, 1, 1);")).toEqual([]);
  });
});
