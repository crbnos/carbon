// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { round, RoundingMode } from "@carbon/database/precision";
import { type CalendarDate, parseDate } from "@internationalized/date";
import { niceAxis } from "~/utils/chart";

/**
 * The issue type a receipt inspection lot's NCR opens with: one for supplier or
 * receiving problems, else the first.
 */
export function receiptLotIssueType<Type extends { id: string; name: string }>(
  types: readonly Type[] | null | undefined
): Type | undefined {
  const list = types ?? [];
  return (
    list.find((type) =>
      /supplier|vendor|receiv|incoming|goods.in/i.test(type.name)
    ) ?? list[0]
  );
}

/**
 * An issue workflow's required action ids, in order and without repeats. A
 * string is read as the workflow form sends it (a JSON list), as a Postgres
 * array literal (`{a,b}`) or as comma-separated ids. Null when a JSON list
 * does not parse.
 */
export function requiredActionIdList(
  value: readonly string[] | string
): string[] | null {
  if (typeof value !== "string") return uniqueIds(value);
  const text = value.trim();
  if (text.startsWith("[")) return jsonIdList(text);
  return uniqueIds(arrayLiteralItems(text));
}

function uniqueIds(ids: readonly unknown[]): string[] {
  return [...new Set(ids.map((id) => String(id).trim()).filter(Boolean))];
}

function jsonIdList(text: string): string[] | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? uniqueIds(parsed) : null;
  } catch {
    return null;
  }
}

/** The items of a Postgres array literal (`{a,"b"}`) or of a comma-separated list. */
function arrayLiteralItems(text: string): string[] {
  const inner =
    text.startsWith("{") && text.endsWith("}") ? text.slice(1, -1) : text;
  return inner.split(",").map((item) => unquoted(item.trim()));
}

function unquoted(text: string): string {
  const quoted = text.length > 1 && text.startsWith('"') && text.endsWith('"');
  return quoted ? text.slice(1, -1) : text;
}

/**
 * A sampling rule as the sampling form saves it: each value is kept only for
 * the plan type that uses it (sample size for First, percentage for
 * Percentage, AQL, inspection level and severity for AQL), the rest are null.
 * A missing value is null; the sampling engine reads a null AQL value, level
 * and severity as 1.0, II and Normal, as the form preselects them.
 */
export function samplingRuleForPlanType(rule: FeatureSamplingRule): {
  [K in keyof FeatureSamplingRule]-?: Exclude<
    FeatureSamplingRule[K],
    undefined
  >;
} {
  const type = rule.samplingPlanType ?? null;
  const aql = type === "AQL";
  return {
    samplingPlanType: type,
    samplingSampleSize:
      type === "First" ? (rule.samplingSampleSize ?? null) : null,
    samplingPercentage:
      type === "Percentage" ? (rule.samplingPercentage ?? null) : null,
    samplingAql: aql ? (rule.samplingAql ?? null) : null,
    samplingInspectionLevel: aql
      ? (rule.samplingInspectionLevel ?? null)
      : null,
    samplingSeverity: aql ? (rule.samplingSeverity ?? null) : null
  };
}

/**
 * A calibration's result as the calibration form decides it: Fail when it
 * requires action, adjustment or repair, else Pass.
 */
export function calibrationInspectionStatus(record: {
  requiresAction?: boolean;
  requiresAdjustment?: boolean;
  requiresRepair?: boolean;
}): "Pass" | "Fail" {
  return record.requiresAction ||
    record.requiresAdjustment ||
    record.requiresRepair
    ? "Fail"
    : "Pass";
}

/**
 * A calibration's flags and the result they decide, as the form saves them: a
 * flag left out is false, as an unticked box.
 */
export function calibrationFlags(record: {
  requiresAction?: boolean;
  requiresAdjustment?: boolean;
  requiresRepair?: boolean;
}) {
  const flags = {
    requiresAction: record.requiresAction ?? false,
    requiresAdjustment: record.requiresAdjustment ?? false,
    requiresRepair: record.requiresRepair ?? false
  };
  return { ...flags, inspectionStatus: calibrationInspectionStatus(flags) };
}

/**
 * Why a calibration's sent `inspectionStatus` is refused: the form has no such
 * field and decides it from the flags, so a sent one must agree with them.
 * Null when it agrees or none was sent.
 */
export function calibrationInspectionStatusRefusal(record: {
  requiresAction?: boolean;
  requiresAdjustment?: boolean;
  requiresRepair?: boolean;
  inspectionStatus?: "Pass" | "Fail";
}): string | null {
  const decided = calibrationInspectionStatus(record);
  if (!record.inspectionStatus || record.inspectionStatus === decided) {
    return null;
  }
  return decided === "Fail"
    ? "A calibration that requires action, adjustment or repair is a Fail. Leave out inspectionStatus, or send Fail"
    : "A calibration that requires no action, adjustment or repair is a Pass. Leave out inspectionStatus, or send Pass";
}

/**
 * The order an inspection plan's characteristics are shown in: by
 * `createdAt`, then by label (natural, so 2 comes before 10), then by id.
 * Characteristics saved together can share a `createdAt`. `createdAt` is
 * compared as text, so it must keep its microseconds.
 */
export function compareInspectionFeatures(
  a: { createdAt?: string | null; label?: string | null; id: string },
  b: { createdAt?: string | null; label?: string | null; id: string }
): number {
  return (
    compareText(a.createdAt ?? "", b.createdAt ?? "") ||
    (a.label ?? "").localeCompare(b.label ?? "", undefined, {
      numeric: true
    }) ||
    a.id.localeCompare(b.id)
  );
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/**
 * A gauge's calibration status as the gauge form derives it from its dates:
 * Pending without a next calibration date, Out-of-Calibration once that date
 * has passed, else In-Calibration when it has a last calibration date, else
 * Pending.
 */
export function gaugeCalibrationStatusFromDates(
  dates: {
    lastCalibrationDate?: string | null;
    nextCalibrationDate?: string | null;
  },
  today: CalendarDate
): "Pending" | "In-Calibration" | "Out-of-Calibration" {
  if (!dates.nextCalibrationDate) return "Pending";
  if (parseDate(dates.nextCalibrationDate).compare(today) < 0) {
    return "Out-of-Calibration";
  }
  return dates.lastCalibrationDate ? "In-Calibration" : "Pending";
}
type Tables = Database["public"]["Tables"];

export type ScarIssue = Pick<
  Tables["nonConformance"]["Row"],
  "nonConformanceId" | "name" | "status"
>;

export type ScarActionTask = Pick<
  Tables["nonConformanceActionTask"]["Row"],
  "id" | "status" | "supplierId" | "notes"
> & { name?: string | null };

export type ScarCompany = Pick<
  Tables["company"]["Row"],
  "name" | "logoLight" | "logoDark"
>;

/**
 * What a SCAR link sends the logged-out supplier: the issue's number, name and
 * status, and the supplier's own action tasks. The issue's description,
 * dispositions, assignees and integration links stay internal.
 */
export function scarForSupplier({
  issue,
  company,
  supplier,
  actionTasks
}: {
  issue: ScarIssue;
  company: ScarCompany | null;
  supplier: { name: string | null } | null;
  actionTasks: ScarActionTask[];
}): {
  issue: ScarIssue;
  company: ScarCompany | null;
  supplier: { name: string | null } | null;
  actionTasks: ScarActionTask[];
} {
  return {
    issue: {
      nonConformanceId: issue.nonConformanceId,
      name: issue.name,
      status: issue.status
    },
    company: company
      ? {
          name: company.name,
          logoLight: company.logoLight,
          logoDark: company.logoDark
        }
      : null,
    supplier: supplier ? { name: supplier.name } : null,
    actionTasks: actionTasks.map((task) => ({
      id: task.id,
      name: task.name ?? null,
      status: task.status,
      supplierId: task.supplierId,
      notes: task.notes
    }))
  };
}

export type IssueTrendSeries = "opened" | "closed" | "target";

/**
 * The Issue Trend chart's Y axis, from 0 to the busiest week or the issue
 * target, whichever is higher. Recharts drops a reference line outside the
 * axis, so an axis fitted to the weeks alone hides a target above them.
 * A series the legend hides is left out, so hiding the target fits the axis
 * to the weeks.
 * `showCounts`: every bar is at most a quarter of the axis, too short to read
 * against the gridlines, so the bars print their counts.
 */
export function issueTrendAxis(
  weeks: readonly { opened?: number; closed?: number }[],
  target: number | null | undefined,
  hidden: { has(series: IssueTrendSeries): boolean } = new Set()
) {
  const busiestWeek = weeks.reduce(
    (max, week) =>
      Math.max(
        max,
        hidden.has("opened") ? 0 : (week.opened ?? 0),
        hidden.has("closed") ? 0 : (week.closed ?? 0)
      ),
    0
  );
  const shownTarget = hidden.has("target") ? 0 : (target ?? 0);
  const axis = niceAxis(0, Math.max(busiestWeek, shownTarget), 5);
  return {
    ...axis,
    showCounts: busiestWeek > 0 && busiestWeek * 4 <= axis.niceMax
  };
}

export type NonTrackedOrigin = "receipt" | "production" | "none";

/**
 * Where an NCR's non-tracked stock stands, from the source documents of its
 * linked inspections. A Receipt reject already wrote the lot off; a Job
 * Operation or First Article lot is WIP that never reached on-hand; with no
 * inspection link the stock is still on hand.
 */
export function nonTrackedOrigin(
  inspectionSources: readonly (string | null | undefined)[]
): NonTrackedOrigin {
  if (inspectionSources.includes("Receipt")) return "receipt";
  return inspectionSources.length > 0 ? "production" : "none";
}

// Sampling standards

/**
 * Attribute sampling standards (ANSI/ASQ Z1.4 and ISO 2859-1).
 *
 * Data tables taken from the standards; ISO 2859-1 cells match Z1.4 for the
 * plans we expose. Divergences should be encoded as overrides in
 * SAMPLING_STANDARDS[standard].* below — do NOT special-case in the resolver.
 *
 * The resolver is a pure function: given a sampling plan, a lot size, and a
 * standard, it returns { sampleSize, acceptance, rejection, codeLetter, standard }.
 * Used by the Quality-tab preview AND by the post-receipt function to snapshot
 * a plan onto each lot.
 */

export const samplingStandards = ["ANSI_Z1_4", "ISO_2859_1"] as const;
export type SamplingStandard = (typeof samplingStandards)[number];

export const samplingPlanTypes = ["All", "First", "Percentage", "AQL"] as const;
export type SamplingPlanType = (typeof samplingPlanTypes)[number];

export const inspectionLevels = [
  "I",
  "II",
  "III",
  "S1",
  "S2",
  "S3",
  "S4"
] as const;
export type InspectionLevel = (typeof inspectionLevels)[number];

export const inspectionSeverities = ["Normal", "Tightened", "Reduced"] as const;
export type InspectionSeverity = (typeof inspectionSeverities)[number];

export const standardAqlValues = [
  0.065, 0.1, 0.15, 0.25, 0.4, 0.65, 1.0, 1.5, 2.5, 4.0, 6.5, 10.0
] as const;
export type StandardAql = (typeof standardAqlValues)[number];

// ---------------------------------------------------------------------------
// Table I — lot size × inspection level → code letter
// Identical between Z1.4 and ISO 2859-1.
// ---------------------------------------------------------------------------

type LotRange = { min: number; max: number };
type CodeLetterRow = {
  range: LotRange;
  levels: Record<InspectionLevel, string>;
};

const CODE_LETTER_TABLE: CodeLetterRow[] = [
  // lot      S1   S2   S3   S4    I    II   III
  { range: r(2, 8), levels: l("A", "A", "A", "A", "A", "A", "B") },
  { range: r(9, 15), levels: l("A", "A", "A", "A", "A", "B", "C") },
  { range: r(16, 25), levels: l("A", "A", "B", "B", "B", "C", "D") },
  { range: r(26, 50), levels: l("A", "B", "B", "C", "C", "D", "E") },
  { range: r(51, 90), levels: l("B", "B", "C", "C", "C", "E", "F") },
  { range: r(91, 150), levels: l("B", "B", "C", "D", "D", "F", "G") },
  { range: r(151, 280), levels: l("B", "C", "D", "E", "E", "G", "H") },
  { range: r(281, 500), levels: l("B", "C", "D", "E", "F", "H", "J") },
  { range: r(501, 1200), levels: l("C", "C", "E", "F", "G", "J", "K") },
  { range: r(1201, 3200), levels: l("C", "D", "E", "G", "H", "K", "L") },
  { range: r(3201, 10000), levels: l("C", "D", "F", "G", "J", "L", "M") },
  { range: r(10001, 35000), levels: l("C", "D", "F", "H", "K", "M", "N") },
  { range: r(35001, 150000), levels: l("D", "E", "G", "J", "L", "N", "P") },
  { range: r(150001, 500000), levels: l("D", "E", "G", "J", "M", "P", "Q") },
  {
    range: r(500001, Number.MAX_SAFE_INTEGER),
    levels: l("D", "E", "H", "K", "N", "Q", "R")
  }
];

function r(min: number, max: number): LotRange {
  return { min, max };
}

function l(
  s1: string,
  s2: string,
  s3: string,
  s4: string,
  i: string,
  ii: string,
  iii: string
): Record<InspectionLevel, string> {
  return { S1: s1, S2: s2, S3: s3, S4: s4, I: i, II: ii, III: iii };
}

// ---------------------------------------------------------------------------
// Table II — code letter × AQL → { n, Ac, Re }
// One block per severity. Special tokens:
//   "↓"  use next lower letter's plan (arrow-down in the book)
//   "↑"  use next higher letter's plan (arrow-up in the book)
// For readability in TS we precompute the dereferenced plans below.
// ---------------------------------------------------------------------------

export type SinglePlanCell = {
  n: number;
  Ac: number;
  Re: number;
};

type SeverityBlock = Record<
  string /* code letter */,
  Record<number /* AQL */, SinglePlanCell>
>;

/**
 * Z1.4 Table II-A — Single sampling, Normal inspection.
 * Rows A–R × AQL 0.065 … 10.0.
 * Source: ANSI/ASQ Z1.4-2003 Table II-A (arrow tokens resolved).
 */
const Z14_SINGLE_NORMAL: SeverityBlock = {
  A: {
    0.065: p(2, 0, 1),
    0.1: p(2, 0, 1),
    0.15: p(2, 0, 1),
    0.25: p(2, 0, 1),
    0.4: p(2, 0, 1),
    0.65: p(2, 0, 1),
    1.0: p(2, 0, 1),
    1.5: p(2, 0, 1),
    2.5: p(2, 0, 1),
    4.0: p(2, 0, 1),
    6.5: p(2, 0, 1),
    10.0: p(2, 0, 1)
  },
  B: {
    0.065: p(3, 0, 1),
    0.1: p(3, 0, 1),
    0.15: p(3, 0, 1),
    0.25: p(3, 0, 1),
    0.4: p(3, 0, 1),
    0.65: p(3, 0, 1),
    1.0: p(3, 0, 1),
    1.5: p(3, 0, 1),
    2.5: p(3, 0, 1),
    4.0: p(3, 0, 1),
    6.5: p(3, 0, 1),
    10.0: p(3, 1, 2)
  },
  C: {
    0.065: p(5, 0, 1),
    0.1: p(5, 0, 1),
    0.15: p(5, 0, 1),
    0.25: p(5, 0, 1),
    0.4: p(5, 0, 1),
    0.65: p(5, 0, 1),
    1.0: p(5, 0, 1),
    1.5: p(5, 0, 1),
    2.5: p(5, 0, 1),
    4.0: p(5, 0, 1),
    6.5: p(5, 1, 2),
    10.0: p(5, 2, 3)
  },
  D: {
    0.065: p(8, 0, 1),
    0.1: p(8, 0, 1),
    0.15: p(8, 0, 1),
    0.25: p(8, 0, 1),
    0.4: p(8, 0, 1),
    0.65: p(8, 0, 1),
    1.0: p(8, 0, 1),
    1.5: p(8, 0, 1),
    2.5: p(8, 0, 1),
    4.0: p(8, 1, 2),
    6.5: p(8, 2, 3),
    10.0: p(8, 3, 4)
  },
  E: {
    0.065: p(13, 0, 1),
    0.1: p(13, 0, 1),
    0.15: p(13, 0, 1),
    0.25: p(13, 0, 1),
    0.4: p(13, 0, 1),
    0.65: p(13, 0, 1),
    1.0: p(13, 0, 1),
    1.5: p(13, 0, 1),
    2.5: p(13, 1, 2),
    4.0: p(13, 2, 3),
    6.5: p(13, 3, 4),
    10.0: p(13, 5, 6)
  },
  F: {
    0.065: p(20, 0, 1),
    0.1: p(20, 0, 1),
    0.15: p(20, 0, 1),
    0.25: p(20, 0, 1),
    0.4: p(20, 0, 1),
    0.65: p(20, 0, 1),
    1.0: p(20, 0, 1),
    1.5: p(20, 1, 2),
    2.5: p(20, 2, 3),
    4.0: p(20, 3, 4),
    6.5: p(20, 5, 6),
    10.0: p(20, 7, 8)
  },
  G: {
    0.065: p(32, 0, 1),
    0.1: p(32, 0, 1),
    0.15: p(32, 0, 1),
    0.25: p(32, 0, 1),
    0.4: p(32, 0, 1),
    0.65: p(32, 0, 1),
    1.0: p(32, 1, 2),
    1.5: p(32, 2, 3),
    2.5: p(32, 3, 4),
    4.0: p(32, 5, 6),
    6.5: p(32, 7, 8),
    10.0: p(32, 10, 11)
  },
  H: {
    0.065: p(50, 0, 1),
    0.1: p(50, 0, 1),
    0.15: p(50, 0, 1),
    0.25: p(50, 0, 1),
    0.4: p(50, 0, 1),
    0.65: p(50, 1, 2),
    1.0: p(50, 2, 3),
    1.5: p(50, 3, 4),
    2.5: p(50, 5, 6),
    4.0: p(50, 7, 8),
    6.5: p(50, 10, 11),
    10.0: p(50, 14, 15)
  },
  J: {
    0.065: p(80, 0, 1),
    0.1: p(80, 0, 1),
    0.15: p(80, 0, 1),
    0.25: p(80, 0, 1),
    0.4: p(80, 1, 2),
    0.65: p(80, 2, 3),
    1.0: p(80, 3, 4),
    1.5: p(80, 5, 6),
    2.5: p(80, 7, 8),
    4.0: p(80, 10, 11),
    6.5: p(80, 14, 15),
    10.0: p(80, 21, 22)
  },
  K: {
    0.065: p(125, 0, 1),
    0.1: p(125, 0, 1),
    0.15: p(125, 0, 1),
    0.25: p(125, 1, 2),
    0.4: p(125, 2, 3),
    0.65: p(125, 3, 4),
    1.0: p(125, 5, 6),
    1.5: p(125, 7, 8),
    2.5: p(125, 10, 11),
    4.0: p(125, 14, 15),
    6.5: p(125, 21, 22),
    10.0: p(125, 21, 22)
  },
  L: {
    0.065: p(200, 0, 1),
    0.1: p(200, 0, 1),
    0.15: p(200, 1, 2),
    0.25: p(200, 2, 3),
    0.4: p(200, 3, 4),
    0.65: p(200, 5, 6),
    1.0: p(200, 7, 8),
    1.5: p(200, 10, 11),
    2.5: p(200, 14, 15),
    4.0: p(200, 21, 22),
    6.5: p(200, 21, 22),
    10.0: p(200, 21, 22)
  },
  M: {
    0.065: p(315, 0, 1),
    0.1: p(315, 1, 2),
    0.15: p(315, 2, 3),
    0.25: p(315, 3, 4),
    0.4: p(315, 5, 6),
    0.65: p(315, 7, 8),
    1.0: p(315, 10, 11),
    1.5: p(315, 14, 15),
    2.5: p(315, 21, 22),
    4.0: p(315, 21, 22),
    6.5: p(315, 21, 22),
    10.0: p(315, 21, 22)
  },
  N: {
    0.065: p(500, 1, 2),
    0.1: p(500, 2, 3),
    0.15: p(500, 3, 4),
    0.25: p(500, 5, 6),
    0.4: p(500, 7, 8),
    0.65: p(500, 10, 11),
    1.0: p(500, 14, 15),
    1.5: p(500, 21, 22),
    2.5: p(500, 21, 22),
    4.0: p(500, 21, 22),
    6.5: p(500, 21, 22),
    10.0: p(500, 21, 22)
  },
  P: {
    0.065: p(800, 2, 3),
    0.1: p(800, 3, 4),
    0.15: p(800, 5, 6),
    0.25: p(800, 7, 8),
    0.4: p(800, 10, 11),
    0.65: p(800, 14, 15),
    1.0: p(800, 21, 22),
    1.5: p(800, 21, 22),
    2.5: p(800, 21, 22),
    4.0: p(800, 21, 22),
    6.5: p(800, 21, 22),
    10.0: p(800, 21, 22)
  },
  Q: {
    0.065: p(1250, 3, 4),
    0.1: p(1250, 5, 6),
    0.15: p(1250, 7, 8),
    0.25: p(1250, 10, 11),
    0.4: p(1250, 14, 15),
    0.65: p(1250, 21, 22),
    1.0: p(1250, 21, 22),
    1.5: p(1250, 21, 22),
    2.5: p(1250, 21, 22),
    4.0: p(1250, 21, 22),
    6.5: p(1250, 21, 22),
    10.0: p(1250, 21, 22)
  },
  R: {
    0.065: p(2000, 5, 6),
    0.1: p(2000, 7, 8),
    0.15: p(2000, 10, 11),
    0.25: p(2000, 14, 15),
    0.4: p(2000, 21, 22),
    0.65: p(2000, 21, 22),
    1.0: p(2000, 21, 22),
    1.5: p(2000, 21, 22),
    2.5: p(2000, 21, 22),
    4.0: p(2000, 21, 22),
    6.5: p(2000, 21, 22),
    10.0: p(2000, 21, 22)
  }
};

/**
 * Z1.4 Table II-B — Tightened. Same sample sizes as Normal, stricter Ac/Re.
 */
const Z14_SINGLE_TIGHTENED: SeverityBlock = {
  A: {
    0.065: p(2, 0, 1),
    0.1: p(2, 0, 1),
    0.15: p(2, 0, 1),
    0.25: p(2, 0, 1),
    0.4: p(2, 0, 1),
    0.65: p(2, 0, 1),
    1.0: p(2, 0, 1),
    1.5: p(2, 0, 1),
    2.5: p(2, 0, 1),
    4.0: p(2, 0, 1),
    6.5: p(2, 0, 1),
    10.0: p(2, 0, 1)
  },
  B: {
    0.065: p(3, 0, 1),
    0.1: p(3, 0, 1),
    0.15: p(3, 0, 1),
    0.25: p(3, 0, 1),
    0.4: p(3, 0, 1),
    0.65: p(3, 0, 1),
    1.0: p(3, 0, 1),
    1.5: p(3, 0, 1),
    2.5: p(3, 0, 1),
    4.0: p(3, 0, 1),
    6.5: p(3, 0, 1),
    10.0: p(3, 1, 2)
  },
  C: {
    0.065: p(5, 0, 1),
    0.1: p(5, 0, 1),
    0.15: p(5, 0, 1),
    0.25: p(5, 0, 1),
    0.4: p(5, 0, 1),
    0.65: p(5, 0, 1),
    1.0: p(5, 0, 1),
    1.5: p(5, 0, 1),
    2.5: p(5, 0, 1),
    4.0: p(5, 0, 1),
    6.5: p(5, 1, 2),
    10.0: p(5, 1, 2)
  },
  D: {
    0.065: p(8, 0, 1),
    0.1: p(8, 0, 1),
    0.15: p(8, 0, 1),
    0.25: p(8, 0, 1),
    0.4: p(8, 0, 1),
    0.65: p(8, 0, 1),
    1.0: p(8, 0, 1),
    1.5: p(8, 0, 1),
    2.5: p(8, 0, 1),
    4.0: p(8, 1, 2),
    6.5: p(8, 1, 2),
    10.0: p(8, 2, 3)
  },
  E: {
    0.065: p(13, 0, 1),
    0.1: p(13, 0, 1),
    0.15: p(13, 0, 1),
    0.25: p(13, 0, 1),
    0.4: p(13, 0, 1),
    0.65: p(13, 0, 1),
    1.0: p(13, 0, 1),
    1.5: p(13, 0, 1),
    2.5: p(13, 1, 2),
    4.0: p(13, 1, 2),
    6.5: p(13, 2, 3),
    10.0: p(13, 3, 4)
  },
  F: {
    0.065: p(20, 0, 1),
    0.1: p(20, 0, 1),
    0.15: p(20, 0, 1),
    0.25: p(20, 0, 1),
    0.4: p(20, 0, 1),
    0.65: p(20, 0, 1),
    1.0: p(20, 0, 1),
    1.5: p(20, 1, 2),
    2.5: p(20, 1, 2),
    4.0: p(20, 2, 3),
    6.5: p(20, 3, 4),
    10.0: p(20, 5, 6)
  },
  G: {
    0.065: p(32, 0, 1),
    0.1: p(32, 0, 1),
    0.15: p(32, 0, 1),
    0.25: p(32, 0, 1),
    0.4: p(32, 0, 1),
    0.65: p(32, 0, 1),
    1.0: p(32, 1, 2),
    1.5: p(32, 1, 2),
    2.5: p(32, 2, 3),
    4.0: p(32, 3, 4),
    6.5: p(32, 5, 6),
    10.0: p(32, 8, 9)
  },
  H: {
    0.065: p(50, 0, 1),
    0.1: p(50, 0, 1),
    0.15: p(50, 0, 1),
    0.25: p(50, 0, 1),
    0.4: p(50, 0, 1),
    0.65: p(50, 1, 2),
    1.0: p(50, 1, 2),
    1.5: p(50, 2, 3),
    2.5: p(50, 3, 4),
    4.0: p(50, 5, 6),
    6.5: p(50, 8, 9),
    10.0: p(50, 12, 13)
  },
  J: {
    0.065: p(80, 0, 1),
    0.1: p(80, 0, 1),
    0.15: p(80, 0, 1),
    0.25: p(80, 0, 1),
    0.4: p(80, 1, 2),
    0.65: p(80, 1, 2),
    1.0: p(80, 2, 3),
    1.5: p(80, 3, 4),
    2.5: p(80, 5, 6),
    4.0: p(80, 8, 9),
    6.5: p(80, 12, 13),
    10.0: p(80, 18, 19)
  },
  K: {
    0.065: p(125, 0, 1),
    0.1: p(125, 0, 1),
    0.15: p(125, 0, 1),
    0.25: p(125, 1, 2),
    0.4: p(125, 1, 2),
    0.65: p(125, 2, 3),
    1.0: p(125, 3, 4),
    1.5: p(125, 5, 6),
    2.5: p(125, 8, 9),
    4.0: p(125, 12, 13),
    6.5: p(125, 18, 19),
    10.0: p(125, 18, 19)
  },
  L: {
    0.065: p(200, 0, 1),
    0.1: p(200, 0, 1),
    0.15: p(200, 1, 2),
    0.25: p(200, 1, 2),
    0.4: p(200, 2, 3),
    0.65: p(200, 3, 4),
    1.0: p(200, 5, 6),
    1.5: p(200, 8, 9),
    2.5: p(200, 12, 13),
    4.0: p(200, 18, 19),
    6.5: p(200, 18, 19),
    10.0: p(200, 18, 19)
  },
  M: {
    0.065: p(315, 0, 1),
    0.1: p(315, 1, 2),
    0.15: p(315, 1, 2),
    0.25: p(315, 2, 3),
    0.4: p(315, 3, 4),
    0.65: p(315, 5, 6),
    1.0: p(315, 8, 9),
    1.5: p(315, 12, 13),
    2.5: p(315, 18, 19),
    4.0: p(315, 18, 19),
    6.5: p(315, 18, 19),
    10.0: p(315, 18, 19)
  },
  N: {
    0.065: p(500, 1, 2),
    0.1: p(500, 1, 2),
    0.15: p(500, 2, 3),
    0.25: p(500, 3, 4),
    0.4: p(500, 5, 6),
    0.65: p(500, 8, 9),
    1.0: p(500, 12, 13),
    1.5: p(500, 18, 19),
    2.5: p(500, 18, 19),
    4.0: p(500, 18, 19),
    6.5: p(500, 18, 19),
    10.0: p(500, 18, 19)
  },
  P: {
    0.065: p(800, 1, 2),
    0.1: p(800, 2, 3),
    0.15: p(800, 3, 4),
    0.25: p(800, 5, 6),
    0.4: p(800, 8, 9),
    0.65: p(800, 12, 13),
    1.0: p(800, 18, 19),
    1.5: p(800, 18, 19),
    2.5: p(800, 18, 19),
    4.0: p(800, 18, 19),
    6.5: p(800, 18, 19),
    10.0: p(800, 18, 19)
  },
  Q: {
    0.065: p(1250, 2, 3),
    0.1: p(1250, 3, 4),
    0.15: p(1250, 5, 6),
    0.25: p(1250, 8, 9),
    0.4: p(1250, 12, 13),
    0.65: p(1250, 18, 19),
    1.0: p(1250, 18, 19),
    1.5: p(1250, 18, 19),
    2.5: p(1250, 18, 19),
    4.0: p(1250, 18, 19),
    6.5: p(1250, 18, 19),
    10.0: p(1250, 18, 19)
  },
  R: {
    0.065: p(2000, 3, 4),
    0.1: p(2000, 5, 6),
    0.15: p(2000, 8, 9),
    0.25: p(2000, 12, 13),
    0.4: p(2000, 18, 19),
    0.65: p(2000, 18, 19),
    1.0: p(2000, 18, 19),
    1.5: p(2000, 18, 19),
    2.5: p(2000, 18, 19),
    4.0: p(2000, 18, 19),
    6.5: p(2000, 18, 19),
    10.0: p(2000, 18, 19)
  }
};

/**
 * Z1.4 Table II-C — Reduced. Smaller sample sizes.
 */
const Z14_SINGLE_REDUCED: SeverityBlock = {
  A: {
    0.065: p(2, 0, 1),
    0.1: p(2, 0, 1),
    0.15: p(2, 0, 1),
    0.25: p(2, 0, 1),
    0.4: p(2, 0, 1),
    0.65: p(2, 0, 1),
    1.0: p(2, 0, 1),
    1.5: p(2, 0, 1),
    2.5: p(2, 0, 1),
    4.0: p(2, 0, 1),
    6.5: p(2, 0, 1),
    10.0: p(2, 0, 2)
  },
  B: {
    0.065: p(2, 0, 1),
    0.1: p(2, 0, 1),
    0.15: p(2, 0, 1),
    0.25: p(2, 0, 1),
    0.4: p(2, 0, 1),
    0.65: p(2, 0, 1),
    1.0: p(2, 0, 1),
    1.5: p(2, 0, 1),
    2.5: p(2, 0, 1),
    4.0: p(2, 0, 1),
    6.5: p(2, 0, 1),
    10.0: p(2, 0, 2)
  },
  C: {
    0.065: p(2, 0, 1),
    0.1: p(2, 0, 1),
    0.15: p(2, 0, 1),
    0.25: p(2, 0, 1),
    0.4: p(2, 0, 1),
    0.65: p(2, 0, 1),
    1.0: p(2, 0, 1),
    1.5: p(2, 0, 1),
    2.5: p(2, 0, 1),
    4.0: p(2, 0, 1),
    6.5: p(2, 0, 2),
    10.0: p(2, 1, 3)
  },
  D: {
    0.065: p(3, 0, 1),
    0.1: p(3, 0, 1),
    0.15: p(3, 0, 1),
    0.25: p(3, 0, 1),
    0.4: p(3, 0, 1),
    0.65: p(3, 0, 1),
    1.0: p(3, 0, 1),
    1.5: p(3, 0, 1),
    2.5: p(3, 0, 1),
    4.0: p(3, 0, 2),
    6.5: p(3, 1, 3),
    10.0: p(3, 1, 4)
  },
  E: {
    0.065: p(5, 0, 1),
    0.1: p(5, 0, 1),
    0.15: p(5, 0, 1),
    0.25: p(5, 0, 1),
    0.4: p(5, 0, 1),
    0.65: p(5, 0, 1),
    1.0: p(5, 0, 1),
    1.5: p(5, 0, 1),
    2.5: p(5, 0, 2),
    4.0: p(5, 1, 3),
    6.5: p(5, 1, 4),
    10.0: p(5, 2, 5)
  },
  F: {
    0.065: p(8, 0, 1),
    0.1: p(8, 0, 1),
    0.15: p(8, 0, 1),
    0.25: p(8, 0, 1),
    0.4: p(8, 0, 1),
    0.65: p(8, 0, 1),
    1.0: p(8, 0, 1),
    1.5: p(8, 0, 2),
    2.5: p(8, 1, 3),
    4.0: p(8, 1, 4),
    6.5: p(8, 2, 5),
    10.0: p(8, 3, 6)
  },
  G: {
    0.065: p(13, 0, 1),
    0.1: p(13, 0, 1),
    0.15: p(13, 0, 1),
    0.25: p(13, 0, 1),
    0.4: p(13, 0, 1),
    0.65: p(13, 0, 1),
    1.0: p(13, 0, 2),
    1.5: p(13, 1, 3),
    2.5: p(13, 1, 4),
    4.0: p(13, 2, 5),
    6.5: p(13, 3, 6),
    10.0: p(13, 5, 8)
  },
  H: {
    0.065: p(20, 0, 1),
    0.1: p(20, 0, 1),
    0.15: p(20, 0, 1),
    0.25: p(20, 0, 1),
    0.4: p(20, 0, 1),
    0.65: p(20, 0, 2),
    1.0: p(20, 1, 3),
    1.5: p(20, 1, 4),
    2.5: p(20, 2, 5),
    4.0: p(20, 3, 6),
    6.5: p(20, 5, 8),
    10.0: p(20, 7, 10)
  },
  J: {
    0.065: p(32, 0, 1),
    0.1: p(32, 0, 1),
    0.15: p(32, 0, 1),
    0.25: p(32, 0, 1),
    0.4: p(32, 0, 2),
    0.65: p(32, 1, 3),
    1.0: p(32, 1, 4),
    1.5: p(32, 2, 5),
    2.5: p(32, 3, 6),
    4.0: p(32, 5, 8),
    6.5: p(32, 7, 10),
    10.0: p(32, 10, 13)
  },
  K: {
    0.065: p(50, 0, 1),
    0.1: p(50, 0, 1),
    0.15: p(50, 0, 1),
    0.25: p(50, 0, 2),
    0.4: p(50, 1, 3),
    0.65: p(50, 1, 4),
    1.0: p(50, 2, 5),
    1.5: p(50, 3, 6),
    2.5: p(50, 5, 8),
    4.0: p(50, 7, 10),
    6.5: p(50, 10, 13),
    10.0: p(50, 14, 17)
  },
  L: {
    0.065: p(80, 0, 1),
    0.1: p(80, 0, 1),
    0.15: p(80, 0, 2),
    0.25: p(80, 1, 3),
    0.4: p(80, 1, 4),
    0.65: p(80, 2, 5),
    1.0: p(80, 3, 6),
    1.5: p(80, 5, 8),
    2.5: p(80, 7, 10),
    4.0: p(80, 10, 13),
    6.5: p(80, 14, 17),
    10.0: p(80, 21, 24)
  },
  M: {
    0.065: p(125, 0, 1),
    0.1: p(125, 0, 2),
    0.15: p(125, 1, 3),
    0.25: p(125, 1, 4),
    0.4: p(125, 2, 5),
    0.65: p(125, 3, 6),
    1.0: p(125, 5, 8),
    1.5: p(125, 7, 10),
    2.5: p(125, 10, 13),
    4.0: p(125, 14, 17),
    6.5: p(125, 21, 24),
    10.0: p(125, 21, 24)
  },
  N: {
    0.065: p(200, 0, 2),
    0.1: p(200, 1, 3),
    0.15: p(200, 1, 4),
    0.25: p(200, 2, 5),
    0.4: p(200, 3, 6),
    0.65: p(200, 5, 8),
    1.0: p(200, 7, 10),
    1.5: p(200, 10, 13),
    2.5: p(200, 14, 17),
    4.0: p(200, 21, 24),
    6.5: p(200, 21, 24),
    10.0: p(200, 21, 24)
  },
  P: {
    0.065: p(315, 1, 3),
    0.1: p(315, 1, 4),
    0.15: p(315, 2, 5),
    0.25: p(315, 3, 6),
    0.4: p(315, 5, 8),
    0.65: p(315, 7, 10),
    1.0: p(315, 10, 13),
    1.5: p(315, 14, 17),
    2.5: p(315, 21, 24),
    4.0: p(315, 21, 24),
    6.5: p(315, 21, 24),
    10.0: p(315, 21, 24)
  },
  Q: {
    0.065: p(500, 1, 4),
    0.1: p(500, 2, 5),
    0.15: p(500, 3, 6),
    0.25: p(500, 5, 8),
    0.4: p(500, 7, 10),
    0.65: p(500, 10, 13),
    1.0: p(500, 14, 17),
    1.5: p(500, 21, 24),
    2.5: p(500, 21, 24),
    4.0: p(500, 21, 24),
    6.5: p(500, 21, 24),
    10.0: p(500, 21, 24)
  },
  R: {
    0.065: p(800, 2, 5),
    0.1: p(800, 3, 6),
    0.15: p(800, 5, 8),
    0.25: p(800, 7, 10),
    0.4: p(800, 10, 13),
    0.65: p(800, 14, 17),
    1.0: p(800, 21, 24),
    1.5: p(800, 21, 24),
    2.5: p(800, 21, 24),
    4.0: p(800, 21, 24),
    6.5: p(800, 21, 24),
    10.0: p(800, 21, 24)
  }
};

function p(n: number, Ac: number, Re: number): SinglePlanCell {
  return { n, Ac, Re };
}

// ---------------------------------------------------------------------------
// Multi-standard registry
// ISO 2859-1 cells currently equal Z1.4; divergences should override here.
// ---------------------------------------------------------------------------

type StandardData = {
  codeLetterTable: CodeLetterRow[];
  normal: SeverityBlock;
  tightened: SeverityBlock;
  reduced: SeverityBlock;
};

export const SAMPLING_STANDARDS: Record<SamplingStandard, StandardData> = {
  ANSI_Z1_4: {
    codeLetterTable: CODE_LETTER_TABLE,
    normal: Z14_SINGLE_NORMAL,
    tightened: Z14_SINGLE_TIGHTENED,
    reduced: Z14_SINGLE_REDUCED
  },
  // ISO 2859-1 inherits identical tables; override individual cells here when
  // a revision of the standard diverges from Z1.4.
  ISO_2859_1: {
    codeLetterTable: CODE_LETTER_TABLE,
    normal: Z14_SINGLE_NORMAL,
    tightened: Z14_SINGLE_TIGHTENED,
    reduced: Z14_SINGLE_REDUCED
  }
};

// ---------------------------------------------------------------------------
// Sampling engine
// ---------------------------------------------------------------------------

export type SamplingPlanInput = {
  type: SamplingPlanType;
  sampleSize?: number | null;
  percentage?: number | null;
  aql?: number | null;
  inspectionLevel?: InspectionLevel | null;
  severity?: InspectionSeverity | null;
};

export type SamplingResult = {
  sampleSize: number;
  acceptance: number;
  rejection: number;
  codeLetter: string | null;
  standard: SamplingStandard;
};

export function getCodeLetter(
  standard: SamplingStandard,
  lotSize: number,
  level: InspectionLevel
): string | null {
  const rows = SAMPLING_STANDARDS[standard].codeLetterTable;
  const row = rows.find(
    (r) => lotSize >= r.range.min && lotSize <= r.range.max
  );
  return row?.levels[level] ?? null;
}

function getSeverityBlock(
  standard: SamplingStandard,
  severity: InspectionSeverity
): SeverityBlock {
  const data = SAMPLING_STANDARDS[standard];
  switch (severity) {
    case "Tightened":
      return data.tightened;
    case "Reduced":
      return data.reduced;
    case "Normal":
    default:
      return data.normal;
  }
}

export function resolveSamplingPlan(
  plan: SamplingPlanInput,
  lotSize: number,
  standard: SamplingStandard
): SamplingResult {
  const safeLot = Math.max(1, round(lotSize, 0, RoundingMode.Down));

  if (plan.type === "All") {
    return {
      sampleSize: safeLot,
      acceptance: 0,
      rejection: 1,
      codeLetter: null,
      standard
    };
  }

  if (plan.type === "First") {
    const n = Math.min(plan.sampleSize ?? 1, safeLot);
    return {
      sampleSize: Math.max(1, n),
      acceptance: 0,
      rejection: 1,
      codeLetter: null,
      standard
    };
  }

  if (plan.type === "Percentage") {
    const pct = Math.max(0, Math.min(100, plan.percentage ?? 100));
    const n = Math.max(
      1,
      Math.min(safeLot, round((safeLot * pct) / 100, 0, RoundingMode.Up))
    );
    return {
      sampleSize: n,
      acceptance: 0,
      rejection: 1,
      codeLetter: null,
      standard
    };
  }

  // AQL
  const level = plan.inspectionLevel ?? "II";
  const severity = plan.severity ?? "Normal";
  const aql = plan.aql ?? 1.0;
  const letter = getCodeLetter(standard, safeLot, level);
  if (!letter) {
    return {
      sampleSize: safeLot,
      acceptance: 0,
      rejection: 1,
      codeLetter: null,
      standard
    };
  }
  const cell = getSeverityBlock(standard, severity)[letter]?.[aql];
  if (!cell) {
    return {
      sampleSize: safeLot,
      acceptance: 0,
      rejection: 1,
      codeLetter: letter,
      standard
    };
  }
  // If the computed sample exceeds the lot, inspect everything.
  if (cell.n >= safeLot) {
    return {
      sampleSize: safeLot,
      acceptance: cell.Ac,
      rejection: cell.Re,
      codeLetter: letter,
      standard
    };
  }
  return {
    sampleSize: cell.n,
    acceptance: cell.Ac,
    rejection: cell.Re,
    codeLetter: letter,
    standard
  };
}

export type FeatureSamplingRule = {
  samplingPlanType?: SamplingPlanType | null;
  samplingSampleSize?: number | null;
  samplingPercentage?: number | null;
  samplingAql?: number | null;
  samplingInspectionLevel?: InspectionLevel | null;
  samplingSeverity?: InspectionSeverity | null;
};

/**
 * Per-feature resolution: a feature's own rule wins, else the inspection
 * document's default rule, else 100% inspection.
 */
export function resolveFeatureSamplingPlan(
  feature: FeatureSamplingRule | null | undefined,
  defaultPlan: SamplingPlanInput | null | undefined,
  lotSize: number,
  standard: SamplingStandard
): SamplingResult {
  const plan: SamplingPlanInput = feature?.samplingPlanType
    ? {
        type: feature.samplingPlanType,
        sampleSize: feature.samplingSampleSize ?? undefined,
        percentage: feature.samplingPercentage ?? undefined,
        aql: feature.samplingAql ?? undefined,
        inspectionLevel: feature.samplingInspectionLevel ?? undefined,
        severity: feature.samplingSeverity ?? undefined
      }
    : (defaultPlan ?? { type: "All" });
  return resolveSamplingPlan(plan, lotSize, standard);
}

/**
 * Pure pieces of the certification lineage resolver (`getCertificationLineage`
 * in quality.service.ts): walking tracked-entity lineage back to the lots that
 * were received, and de-duplicating the resulting certificate rows. No I/O —
 * the service injects the one query the walk needs.
 */

/** One backwards lineage edge: `id` is an entity `sourceEntityId` came from. */
export type LineageEdge = {
  sourceEntityId: string;
  id: string;
  attributes: Record<string, unknown> | null;
};

export type CertificationLineageRow = {
  kind: "Material" | "Special Process" | "Functional Test" | "Other";
  name: string;
  specification: string | null;
  supplierId: string | null;
  supplierName: string | null;
  certificateId: string | null;
  certificateNumber: string | null;
  documentId: string | null;
  receiptLineId: string | null;
  jobOperationId: string | null;
  trackedEntityIds: string[];
  missing: boolean;
};

// Written by post-receipt / update_receipt_line_batch_tracking on every
// entity a receipt creates.
const RECEIPT_LINE_ATTRIBUTE = "Receipt Line";

function receiptLineOf(
  attributes: Record<string, unknown> | null
): string | null {
  const value = attributes?.[RECEIPT_LINE_ATTRIBUTE];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function addRoot(
  roots: Map<string, string[]>,
  receiptLineId: string,
  entityId: string
) {
  const ids = roots.get(receiptLineId);
  if (!ids) {
    roots.set(receiptLineId, [entityId]);
  } else if (!ids.includes(entityId)) {
    ids.push(entityId);
  }
}

/**
 * Breadth-first walk from the start entities back through their lineage until
 * each branch reaches an entity that was received (carries a `Receipt Line`
 * attribute). A received entity is a root: the walk does not continue past it.
 * A visited set makes cycles terminate; `maxDepth` caps the number of hops.
 *
 * Returns receiptLineId → the received (root) entity ids on that line.
 */
export async function findReceivedRoots(
  start: { id: string; attributes: Record<string, unknown> | null }[],
  fetchAncestors: (ids: string[]) => Promise<LineageEdge[]>,
  maxDepth = 12
): Promise<Map<string, string[]>> {
  const roots = new Map<string, string[]>();
  const visited = new Set<string>();
  let frontier: string[] = [];

  for (const entity of start) {
    if (visited.has(entity.id)) continue;
    visited.add(entity.id);
    const receiptLineId = receiptLineOf(entity.attributes);
    if (receiptLineId) {
      addRoot(roots, receiptLineId, entity.id);
    } else {
      frontier.push(entity.id);
    }
  }

  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth++) {
    const edges = await fetchAncestors(frontier);
    const next: string[] = [];
    for (const edge of edges) {
      if (visited.has(edge.id)) continue;
      visited.add(edge.id);
      const receiptLineId = receiptLineOf(edge.attributes);
      if (receiptLineId) {
        addRoot(roots, receiptLineId, edge.id);
      } else {
        next.push(edge.id);
      }
    }
    frontier = next;
  }

  return roots;
}

/**
 * One row per certificate; rows without a certificate (`missing`) collapse per
 * receipt line, else per job operation, else per name. Merged rows keep the
 * first row's fields and the union of their tracked entity ids.
 */
export function dedupeLineageRows(
  rows: CertificationLineageRow[]
): CertificationLineageRow[] {
  const byKey = new Map<string, CertificationLineageRow>();

  for (const row of rows) {
    const key =
      row.certificateId ??
      `missing:${row.receiptLineId ?? row.jobOperationId ?? row.name}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...row, trackedEntityIds: [...row.trackedEntityIds] });
      continue;
    }
    for (const id of row.trackedEntityIds) {
      if (!existing.trackedEntityIds.includes(id)) {
        existing.trackedEntityIds.push(id);
      }
    }
  }

  return [...byKey.values()];
}

/**
 * Pure AS9102 row derivation for First Article reports: Form 3 (design
 * characteristics) from a lot's plan features and readings, and the Form 1
 * index part types. No I/O — shared by the FAI detail page and the FAIR PDF so
 * the screen and the stored record can never disagree.
 */

export type FirstArticleFeature = {
  id: string;
  label: string;
  description: string | null;
  type: string;
  nominalValue: string | null;
  tolerancePlus: string | null;
  toleranceMinus: string | null;
  unit: string | null;
  designator: string | null;
  referenceLocation: string | null;
  materialCondition: "RFS" | "MMC" | "LMC" | null;
  sizeFeatureId: string | null;
};

export type FirstArticleMeasurement = {
  value: number | null;
  status: string;
  bonus: number | null;
  allowable: number | null;
  notes: string | null;
};

export type FirstArticleCharacteristicStatus = "Pending" | "Passed" | "Failed";

export type Form3Row = {
  featureId: string;
  characteristicNumber: string;
  referenceLocation: string | null;
  designator: string | null;
  requirement: string;
  results: string | null;
  status: FirstArticleCharacteristicStatus;
  /** The lot's NCR number, only on a Failed row. */
  nonconformanceNumber: string | null;
  notes: string | null;
};

export type FirstArticleIndexPartType = "Sub-assembly" | "COTS";

// Mirrors the engine's `parseSpecNumber` (functions/shared/inspection-verdict):
// a spec is numeric when it parses after an optional leading "+".
function parseSpecNumber(value: string | null | undefined): number | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed.replace(/^\+/, ""));
  return Number.isNaN(parsed) ? null : parsed;
}

/** A tolerance as written on the plan, unsigned ("+0.005" → "0.005"). */
function toleranceText(value: string | null): string | null {
  if (value == null) return null;
  const trimmed = value.trim().replace(/^[+-]/, "");
  return trimmed === "" ? null : trimmed;
}

function isNumericMeasurement(feature: FirstArticleFeature): boolean {
  return (
    feature.type === "Measurement" &&
    parseSpecNumber(feature.nominalValue) !== null
  );
}

function conditionSymbol(
  condition: FirstArticleFeature["materialCondition"]
): string {
  if (condition === "MMC") return " Ⓜ";
  if (condition === "LMC") return " Ⓛ";
  return "";
}

/**
 * Form 3 field 8. A numeric Measurement reads "nominal ±tol unit" when both
 * tolerances are equal, else "nominal +plus/-minus unit", with Ⓜ/Ⓛ for a
 * geometric tolerance at a material condition. Anything else is described by
 * its text (description, then a non-numeric nominal such as a GD&T callout,
 * then the label).
 */
export function formatRequirement(feature: FirstArticleFeature): string {
  if (!isNumericMeasurement(feature)) {
    return (
      feature.description?.trim() ||
      feature.nominalValue?.trim() ||
      feature.label
    );
  }

  const nominal = (feature.nominalValue ?? "").trim();
  const plus = toleranceText(feature.tolerancePlus);
  const minus = toleranceText(feature.toleranceMinus);
  const unit = feature.unit?.trim() ? ` ${feature.unit.trim()}` : "";

  let tolerance = "";
  if (plus !== null || minus !== null) {
    const plusValue = parseSpecNumber(plus) ?? 0;
    const minusValue = parseSpecNumber(minus) ?? 0;
    tolerance =
      plusValue === minusValue
        ? ` ±${plus ?? minus}`
        : ` +${plus ?? "0"}/-${minus ?? "0"}`;
  }

  return `${nominal}${tolerance}${unit}${conditionSymbol(feature.materialCondition)}`;
}

/**
 * Form 3 field 9. Null while the characteristic has no reading (or a Pending
 * one). A numeric reading prints its value, an attribute reading "Accept" or
 * "Reject". A geometric reading that only passed because of its bonus
 * tolerance says so, and the reading's note is appended.
 */
export function formatResults(
  feature: FirstArticleFeature,
  measurement: FirstArticleMeasurement | null | undefined,
  sizeLabel: string | null
): string | null {
  if (!measurement || measurement.status === "Pending") return null;

  const numeric = isNumericMeasurement(feature) && measurement.value != null;
  let result = numeric
    ? String(measurement.value)
    : measurement.status === "Passed"
      ? "Accept"
      : "Reject";

  const condition = feature.materialCondition;
  if (
    numeric &&
    (condition === "MMC" || condition === "LMC") &&
    measurement.status === "Passed" &&
    (measurement.bonus ?? 0) > 0
  ) {
    const stated =
      (parseSpecNumber(feature.nominalValue) ?? 0) +
      Math.abs(parseSpecNumber(feature.tolerancePlus) ?? 0);
    if ((measurement.value as number) > stated) {
      const size = sizeLabel ? `; size #${sizeLabel}` : "";
      result += ` — Accept with ${condition} (bonus ${measurement.bonus}, allowable ${measurement.allowable ?? ""}${size})`;
    }
  }

  const note = measurement.notes?.trim();
  if (note) result += ` — ${note}`;

  return result;
}

function toStatus(
  status: string | undefined
): FirstArticleCharacteristicStatus {
  return status === "Passed" || status === "Failed" ? status : "Pending";
}

/**
 * One Form 3 row per plan feature, sorted numeric-aware by characteristic
 * number ("2" before "10"). The NCR number is only printed on failed rows.
 */
export function buildForm3Rows(
  features: FirstArticleFeature[],
  measurementByFeatureId: Map<string, FirstArticleMeasurement>,
  ncrNumber: string | null
): Form3Row[] {
  const labelById = new Map(features.map((f) => [f.id, f.label]));

  return features
    .map((feature) => {
      const measurement = measurementByFeatureId.get(feature.id);
      const status = toStatus(measurement?.status);
      const sizeLabel = feature.sizeFeatureId
        ? (labelById.get(feature.sizeFeatureId) ?? null)
        : null;
      return {
        featureId: feature.id,
        characteristicNumber: feature.label,
        referenceLocation: feature.referenceLocation,
        designator: feature.designator,
        requirement: formatRequirement(feature),
        results: formatResults(feature, measurement, sizeLabel),
        status,
        nonconformanceNumber: status === "Failed" ? ncrNumber : null,
        notes: measurement?.notes?.trim() || null
      };
    })
    .sort((a, b) =>
      a.characteristicNumber.localeCompare(b.characteristicNumber, undefined, {
        numeric: true
      })
    );
}

/** Characteristic numbers used by more than one row, sorted numeric-aware. */
export function duplicateNumbers(
  rows: Pick<Form3Row, "characteristicNumber">[]
) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(
      row.characteristicNumber,
      (counts.get(row.characteristicNumber) ?? 0) + 1
    );
  }
  return [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([number]) => number)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/**
 * Form 1 field 17 for a make method's material. Raw materials (and the other
 * non-part item types) are not indexed — materials are reported on Form 2. A
 * made child is a sub-assembly with its own FAI; anything bought is COTS.
 */
export function indexPartType(material: {
  itemType: string | null;
  methodType: string | null;
}): FirstArticleIndexPartType | null {
  if (
    !material.itemType ||
    ["Material", "Consumable", "Service", "Tool"].includes(material.itemType)
  ) {
    return null;
  }
  return material.methodType === "Make to Order" ? "Sub-assembly" : "COTS";
}
