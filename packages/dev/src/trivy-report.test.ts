// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findings, renderReport } from "./trivy-report.ts";

const tar = () => ({
  VulnerabilityID: "CVE-2026-1",
  PkgName: "tar",
  InstalledVersion: "7.5.1",
  FixedVersion: "7.5.2",
  Severity: "HIGH",
  PrimaryURL: "https://avd.aquasec.com/nvd/cve-2026-1"
});

const main = {
  Results: [{ Target: "pnpm-lock.yaml", Vulnerabilities: [tar()] }]
};

const change = {
  Results: [
    { Target: "pnpm-lock.yaml", Vulnerabilities: [tar()] },
    { Target: "scripts/x/pnpm-lock.yaml", Vulnerabilities: [tar()] },
    {
      Target: "deploy.env",
      Secrets: [
        {
          RuleID: "aws-access-key-id",
          Title: "AWS | Access Key ID",
          Severity: "CRITICAL",
          StartLine: 3
        }
      ]
    },
    {
      Target: "Dockerfile",
      Misconfigurations: [
        {
          ID: "DS-0002",
          Title: "Image user should not be root",
          Severity: "HIGH",
          Status: "FAIL"
        },
        { ID: "DS-0001", Title: "Pinned tag", Severity: "HIGH", Status: "PASS" }
      ]
    }
  ]
};

describe("the Trivy comment", () => {
  it("lists one package version found in two lockfiles once, with both", () => {
    const rows = findings(change).filter((f) => f.section === "Packages");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.cells[5]).toBe("pnpm-lock.yaml, scripts/x/pnpm-lock.yaml");
  });

  it("leaves out checks that passed, and lists CRITICAL first", () => {
    expect(findings(change).map((f) => f.key)).toEqual([
      "secret:aws-access-key-id:deploy.env",
      "misconfig:DS-0002:Dockerfile",
      "vuln:CVE-2026-1:tar@7.5.1"
    ]);
  });

  it("names what the change adds, and folds what main has already", () => {
    const body = renderReport(change, main);
    expect(body).toContain("this change adds 2 HIGH or CRITICAL findings");
    expect(body).toContain("<details><summary>Already on main: 1</summary>");
    expect(body).toContain(
      "| CRITICAL | AWS \\| Access Key ID | deploy.env:3 |"
    );
  });

  it("says when the change adds nothing, and what it removes", () => {
    const body = renderReport({ Results: [] }, main);
    expect(body).toContain(
      "### ✅ Trivy: this change adds no HIGH or CRITICAL findings"
    );
    expect(body).toContain("It removes 1 that main has.");
  });

  it("lists every finding when there is no base to compare with", () => {
    expect(renderReport(main)).toContain(
      "### 🔴 Trivy: 1 HIGH or CRITICAL findings"
    );
  });
});
