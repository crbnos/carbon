// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { SourceFile } from "../../check";
import { ruleInTaskRouter } from "./rule-in-task-router";

const ROUTER = [
  "# Carbon",
  "",
  "## Task Router",
  "",
  "- A rule (`.claude/rules/<name>.md`) is a convention: coding-conventions, not-a-name.",
  "",
  "Rules, by area:",
  "",
  "- Code and docs: coding-conventions, testing",
  "- Database: conventions-database, database-patterns,",
  "  authz-manifest",
  "",
  "Skills: `.claude/skills/<name>/SKILL.md`, index `.claude/skills/README.md`.",
  "",
  "- `feature`: research to execution",
  "",
  "## Architecture",
  ""
].join("\n");

const rule = (name: string) => ({
  file: `.claude/rules/${name}.md`,
  contents: "# Rule\n"
});

const found = (guides: SourceFile[]) =>
  ruleInTaskRouter
    .find({ repo: { guides, tracked: [], generated: [] } })
    .map((v) => `${v.file}:${v.line} ${v.snippet}`);

const LISTED = [
  "coding-conventions",
  "testing",
  "conventions-database",
  "database-patterns",
  "authz-manifest"
];

describe("rule-in-task-router", () => {
  it("accepts every listed name as a rule, wrap lines included", () => {
    expect(
      found([{ file: "AGENTS.md", contents: ROUTER }, ...LISTED.map(rule)])
    ).toEqual([]);
  });

  it("rule-in-task-router flags a top-level rule the Task Router does not list", () => {
    expect(
      found([
        { file: "AGENTS.md", contents: ROUTER },
        ...LISTED.map(rule),
        rule("erp-routes")
      ])
    ).toEqual([".claude/rules/erp-routes.md:0 erp-routes"]);
  });

  it("rule-in-task-router flags a listed name that is not a rule", () => {
    expect(
      found([
        { file: "AGENTS.md", contents: ROUTER },
        ...LISTED.filter((name) => name !== "authz-manifest").map(rule)
      ])
    ).toEqual(["AGENTS.md:11 authz-manifest"]);
  });

  it("does not ask the Task Router to list a rule in a subfolder", () => {
    expect(
      found([
        { file: "AGENTS.md", contents: ROUTER },
        ...LISTED.map(rule),
        rule("feature-guides/kanban-system")
      ])
    ).toEqual([]);
  });

  it("says how to fix each", () => {
    expect(
      ruleInTaskRouter
        .find({
          repo: {
            guides: [
              { file: "AGENTS.md", contents: ROUTER },
              ...LISTED.filter((name) => name !== "testing").map(rule),
              rule("erp-routes")
            ],
            tracked: [],
            generated: []
          }
        })
        .map((v) => v.message)
    ).toEqual([
      "Add erp-routes to the Task Router in AGENTS.md, or, if it describes one feature, move it beside that feature's code.",
      "AGENTS.md names the rule testing, which does not exist: delete the name, or point it at the rule's new name."
    ]);
  });
});
