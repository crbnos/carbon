// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The Trivy comment on a pull request (.github/workflows/trivy.yml): what the
// change brings in, then what main has already. The workflow runs this file
// with Node's own type stripping, before any install: it imports only node:.

import { readFileSync } from "node:fs";

type TrivyReport = {
  Results?: {
    Target: string;
    Vulnerabilities?: {
      VulnerabilityID: string;
      PkgName: string;
      InstalledVersion: string;
      FixedVersion?: string;
      Severity: string;
      PrimaryURL?: string;
    }[];
    Secrets?: {
      RuleID: string;
      Title: string;
      Severity: string;
      StartLine: number;
    }[];
    Misconfigurations?: {
      ID: string;
      Title: string;
      Severity: string;
      Status: string;
    }[];
  }[];
};

type Finding = {
  /** The same finding in two scans has the same key. */
  key: string;
  section: "Packages" | "Secrets" | "Configuration";
  severity: string;
  cells: string[];
};

const HEADERS: Record<Finding["section"], string[]> = {
  Packages: [
    "Severity",
    "Package",
    "Installed",
    "Fixed in",
    "Advisory",
    "Lockfile"
  ],
  Secrets: ["Severity", "Secret", "File"],
  Configuration: ["Severity", "Check", "File"]
};

const ROWS_PER_TABLE = 25;

/** Text from an advisory or a file path, safe inside a table cell. */
function cell(text: string): string {
  return text
    .replace(/[\r\n]+/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/</g, "&lt;");
}

export function findings(report: TrivyReport): Finding[] {
  const found = new Map<string, Finding>();
  for (const result of report.Results ?? []) {
    for (const v of result.Vulnerabilities ?? []) {
      const key = `vuln:${v.VulnerabilityID}:${v.PkgName}@${v.InstalledVersion}`;
      const advisory = v.PrimaryURL
        ? `[${cell(v.VulnerabilityID)}](${v.PrimaryURL})`
        : cell(v.VulnerabilityID);
      const prior = found.get(key);
      // One package version in several lockfiles is one row.
      if (prior) prior.cells[5] += `, ${cell(result.Target)}`;
      else
        found.set(key, {
          key,
          section: "Packages",
          severity: v.Severity,
          cells: [
            v.Severity,
            cell(v.PkgName),
            cell(v.InstalledVersion),
            v.FixedVersion ? cell(v.FixedVersion) : "no fix yet",
            advisory,
            cell(result.Target)
          ]
        });
    }
    for (const s of result.Secrets ?? []) {
      // Not by line: a line moving is not a new secret.
      const key = `secret:${s.RuleID}:${result.Target}`;
      found.set(key, {
        key,
        section: "Secrets",
        severity: s.Severity,
        cells: [
          s.Severity,
          cell(s.Title),
          `${cell(result.Target)}:${s.StartLine}`
        ]
      });
    }
    for (const m of result.Misconfigurations ?? []) {
      if (m.Status !== "FAIL") continue;
      const key = `misconfig:${m.ID}:${result.Target}`;
      found.set(key, {
        key,
        section: "Configuration",
        severity: m.Severity,
        cells: [
          m.Severity,
          `${cell(m.ID)} ${cell(m.Title)}`,
          cell(result.Target)
        ]
      });
    }
  }
  return [...found.values()].sort((a, b) =>
    a.severity === b.severity
      ? a.key.localeCompare(b.key)
      : a.severity === "CRITICAL"
        ? -1
        : 1
  );
}

function tables(list: Finding[]): string {
  const out: string[] = [];
  for (const section of ["Packages", "Secrets", "Configuration"] as const) {
    const rows = list.filter((f) => f.section === section);
    if (rows.length === 0) continue;
    const headers = HEADERS[section];
    out.push(
      `**${section}** (${rows.length})`,
      "",
      `| ${headers.join(" | ")} |`,
      `| ${headers.map(() => "---").join(" | ")} |`,
      ...rows.slice(0, ROWS_PER_TABLE).map((f) => `| ${f.cells.join(" | ")} |`)
    );
    if (rows.length > ROWS_PER_TABLE)
      out.push(
        "",
        `And ${rows.length - ROWS_PER_TABLE} more on the run's page.`
      );
    out.push("");
  }
  return out.join("\n");
}

/** The comment. Without a base scan (a push to main, the nightly run) every
 *  finding is listed as found. */
export function renderReport(head: TrivyReport, base?: TrivyReport): string {
  const all = findings(head);
  const onMain = new Set(base ? findings(base).map((f) => f.key) : []);
  const added = base ? all.filter((f) => !onMain.has(f.key)) : all;
  const already = base ? all.filter((f) => onMain.has(f.key)) : [];
  const fixed = base
    ? findings(base).filter((f) => !all.some((g) => g.key === f.key)).length
    : 0;

  const lines: string[] = [];
  if (!base) {
    lines.push(
      all.length
        ? `### 🔴 Trivy: ${all.length} HIGH or CRITICAL findings`
        : "### ✅ Trivy: no HIGH or CRITICAL findings"
    );
    lines.push("", tables(all));
  } else {
    lines.push(
      added.length
        ? `### 🔴 Trivy: this change adds ${added.length} HIGH or CRITICAL ${added.length === 1 ? "finding" : "findings"}`
        : "### ✅ Trivy: this change adds no HIGH or CRITICAL findings"
    );
    if (fixed) lines.push("", `It removes ${fixed} that main has.`);
    if (added.length) lines.push("", tables(added));
    if (already.length)
      lines.push(
        "",
        `<details><summary>Already on main: ${already.length}</summary>`,
        "",
        tables(already),
        "</details>"
      );
  }
  lines.push(
    "",
    "<sub>Fix a package by moving it to the version under Fixed in (`overrides` in `pnpm-workspace.yaml` for one that is not a direct dependency). Accept a finding in `.trivyignore`, with the reason above it.</sub>"
  );
  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n")}\n`;
}

// node packages/dev/src/trivy-report.ts head.json [base.json]
if (import.meta.main) {
  const [headPath, basePath] = process.argv.slice(2);
  const read = (path: string) =>
    JSON.parse(readFileSync(path, "utf8")) as TrivyReport;
  process.stdout.write(
    renderReport(read(headPath!), basePath ? read(basePath) : undefined)
  );
}
