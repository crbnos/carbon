// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseAbsolute } from "@internationalized/date";
import { round } from "../precision";
import type { RecordInstant, RecordQuantity } from "./types";

/** Code-unit order, never localeCompare: that depends on the ICU build, so the hash would too. */
export function compareText(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareNumber(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareBy(...results: number[]): number {
  return results.find((result) => result !== 0) ?? 0;
}

export function quantity(value: RecordQuantity | null | undefined): number {
  return round(Number(value ?? 0));
}

/** A Date from the driver is an absolute instant (the date-handling exception). */
export function toInstant(value: RecordInstant): string {
  return typeof value === "string" ? value : value.toISOString();
}

export function compareInstant(a: RecordInstant, b: RecordInstant): number {
  return parseAbsolute(toInstant(a), "UTC").compare(
    parseAbsolute(toInstant(b), "UTC")
  );
}

/** JSON with object keys in a fixed order, so equal records give equal text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => compareText(a, b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
