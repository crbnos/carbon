// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { matcher, normalize, type Options } from "./normalize.ts";
import type { Accepted, Exchange } from "./types.ts";

export type Difference = {
  path: string;
  a: unknown;
  b: unknown;
  accepted?: string;
};
export type CaseReport = { id: string; differences: Difference[] };
export type Report = {
  compared: number;
  matched: number;
  /** Cases with a difference nobody accepted. */
  failed: CaseReport[];
  /** Cases whose every difference was accepted. */
  accepted: CaseReport[];
};

const MISSING = "<missing>";

export function differences(a: unknown, b: unknown, path = ""): Difference[] {
  if (a === b) return [];
  const bothObjects = a && b && typeof a === "object" && typeof b === "object";
  if (!bothObjects || Array.isArray(a) !== Array.isArray(b))
    return [{ path, a, b }];
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const out: Difference[] = [];
  for (const k of keys) {
    const p = path ? `${path}.${k}` : k;
    const av = k in a ? (a as Record<string, unknown>)[k] : MISSING;
    const bv = k in b ? (b as Record<string, unknown>)[k] : MISSING;
    out.push(...differences(av, bv, p));
  }
  return out;
}

/** Compares run `b` to run `a` case by case; `a` is the reference (Supabase). */
export function compare(
  a: Exchange[],
  b: Exchange[],
  options: Options,
  accepted: Accepted[] = []
): Report {
  const rules = accepted.map((r) => ({
    id: matcher([r.id]),
    path: matcher([r.path]),
    reason: r.reason
  }));
  const byId = new Map(b.map((e) => [e.id, e]));
  const report: Report = { compared: 0, matched: 0, failed: [], accepted: [] };

  for (const ea of a) {
    report.compared++;
    const eb = byId.get(ea.id);
    // Row changes only when both runs captured them: a recording has none.
    const effects = Boolean(ea.effects && eb?.effects);
    const diffs: Difference[] = eb
      ? differences(
          normalize(ea, options, effects),
          normalize(eb, options, effects)
        )
      : [{ path: "", a: "present", b: MISSING }];
    if (diffs.length === 0) {
      report.matched++;
      continue;
    }
    for (const d of diffs)
      d.accepted = rules.find((r) => r.id(ea.id) && r.path(d.path))?.reason;
    const entry = { id: ea.id, differences: diffs };
    (diffs.every((d) => d.accepted) ? report.accepted : report.failed).push(
      entry
    );
  }
  return report;
}

const show = (v: unknown) => {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > 120 ? `${s.slice(0, 117)}...` : s;
};

export function formatReport(report: Report, limit = 20): string {
  const lines = [
    `# Parity report`,
    "",
    `${report.matched} of ${report.compared} cases match; ${report.accepted.length} differ only as accepted; ${report.failed.length} differ.`
  ];
  const section = (title: string, cases: CaseReport[]) => {
    if (cases.length === 0) return;
    lines.push("", `## ${title}`);
    for (const c of cases) {
      lines.push(
        "",
        `### ${c.id}`,
        "",
        "| path | reference | candidate | accepted |",
        "|---|---|---|---|"
      );
      for (const d of c.differences.slice(0, limit)) {
        lines.push(
          `| \`${d.path || "(case)"}\` | \`${show(d.a)}\` | \`${show(d.b)}\` | ${d.accepted ?? ""} |`
        );
      }
      if (c.differences.length > limit)
        lines.push(`| … ${c.differences.length - limit} more | | | |`);
    }
  };
  section("Differences", report.failed);
  section("Accepted differences", report.accepted);
  return `${lines.join("\n")}\n`;
}
