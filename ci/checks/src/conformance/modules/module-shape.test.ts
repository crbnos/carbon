// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { ModuleDir } from "../../check";
import { moduleShape } from "./module-shape";

const mod = (name: string, entries: string[]): ModuleDir => ({
  name,
  dir: `/x/${name}`,
  entries
});

const COMPLIANT = [
  "sales.service.ts",
  "sales.models.ts",
  "types.ts",
  "ui",
  "sales.server.ts"
];

const inspect = (module: ModuleDir) => moduleShape.find({ modules: [module] });

describe("moduleShape", () => {
  it("passes a compliant module", () => {
    expect(inspect(mod("sales", COMPLIANT))).toHaveLength(0);
  });

  it("flags a missing required entry (types.ts)", () => {
    const v = inspect(
      mod("sales", ["sales.service.ts", "sales.models.ts", "ui"])
    );
    expect(v).toHaveLength(1);
    expect(v[0]?.snippet).toBe("missing:types.ts");
  });

  it("flags an extra service file", () => {
    const v = inspect(
      mod("settings", [
        ...COMPLIANT.map((e) => e.replace("sales", "settings")),
        "backups.service.ts"
      ])
    );
    expect(v.map((x) => x.snippet)).toContain(
      "extra-service:backups.service.ts"
    );
  });

  it("accepts the .ee-licensed service/server variant as the primary file", () => {
    const v = inspect(
      mod("widget", [
        "widget.ee.service.ts",
        "widget.models.ts",
        "types.ts",
        "ui",
        "widget.ee.server.ts"
      ])
    );
    expect(v).toHaveLength(0);
  });

  it("still flags a second service file alongside the .ee variant", () => {
    const v = inspect(
      mod("widget", [
        "widget.ee.service.ts",
        "widget.models.ts",
        "types.ts",
        "ui",
        "extra.service.ts"
      ])
    );
    expect(v.map((x) => x.snippet)).toContain("extra-service:extra.service.ts");
  });

  it("flags a missing primary service file", () => {
    const v = inspect(mod("sales", ["sales.models.ts", "types.ts", "ui"]));
    expect(v.map((x) => x.snippet)).toContain("missing:sales.service.ts");
  });

  it("flags a barrel", () => {
    const v = inspect(
      mod("sales", [...COMPLIANT, "index.ts", "index.server.ts"])
    );
    expect(v.map((x) => x.snippet)).toEqual([
      "barrel:index.ts",
      "barrel:index.server.ts"
    ]);
  });

  it("allows one server file, and its tests", () => {
    const v = inspect(
      mod("sales", [
        ...COMPLIANT,
        "sales.server.test.ts",
        "sales.documents.server.tsx",
        "timezone.server.ts"
      ])
    );
    expect(v.map((x) => x.snippet)).toEqual([
      "extra-server:sales.documents.server.tsx",
      "extra-server:timezone.server.ts"
    ]);
  });

  it("module-shape flags a loose top-level file and names where it goes", () => {
    const v = inspect(
      mod("production", [
        "production.service.ts",
        "production.models.ts",
        "production.server.ts",
        "types.ts",
        "ui",
        "scheduling.ts",
        "useProductionPlan.tsx"
      ])
    );
    expect(v.map((x) => x.snippet)).toEqual([
      "misplaced:scheduling.ts",
      "misplaced:useProductionPlan.tsx"
    ]);
    expect(v[0]?.message).toContain("production.utils.ts");
  });

  it("allows the utils file, pdf documents, tests and non-code files", () => {
    const v = inspect(
      mod("sales", [
        ...COMPLIANT,
        "sales.utils.ts",
        "SalesOrderPdf.pdf.tsx",
        "sales.utils.test.ts",
        "scheduling.test.tsx",
        "AGENTS.md",
        "docs"
      ])
    );
    expect(v).toEqual([]);
  });

  it("allows a .d.json.ts declaration only beside its .json", () => {
    const v = inspect(
      mod("quality", [
        ...COMPLIANT.map((e) => e.replace("sales", "quality")),
        "templates.d.json.ts",
        "templates.json",
        "orphan.d.json.ts"
      ])
    );
    expect(v.map((x) => x.snippet)).toEqual(["misplaced:orphan.d.json.ts"]);
  });

  it("reports an extra service file once, not also as misplaced", () => {
    const v = inspect(mod("sales", [...COMPLIANT, "pricing.service.ts"]));
    expect(v.map((x) => x.snippet)).toEqual([
      "extra-service:pricing.service.ts"
    ]);
  });
});
