// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { loadGuides } from "../../sources/guides";

// The root AGENTS.md is how an agent learns which conventions exist before a
// file in play loads one. Its Task Router lists every top-level rule by bare
// name, in the bullets after the line `Rules, by area:` (`- Area: a, b,` with
// indented wrap lines, ended by text that is not a bullet or a heading). A
// rule missing from that list is found only by accident, and a name in it
// with no rule sends the agent to nothing. Rules in a subfolder of
// .claude/rules are pointers to a feature's guide and are not listed.
export const ruleInTaskRouter = defineCheck({
  id: "rule-in-task-router",
  description:
    "Every top-level .claude/rules/<name>.md is listed by name in the root AGENTS.md Task Router, and every name listed there is a top-level rule.",
  provenance: {
    deprecates:
      "a rule the Task Router does not list, or a listed rule that is gone",
    replacedBy: "adding or removing the name in the Task Router with the rule",
    since: "2026-12-01",
    guards: {
      rule: ".claude/rules/keep-sources-in-sync.md",
      reason:
        "The Task Router is the index of conventions: a rule it omits is missed, and a name it keeps after the rule is gone is a dead end"
    }
  },
  reads: { repo: loadGuides },
  rule() {
    const listedRules = (contents: string) => {
      const lines = contents.split("\n");
      const router = lines.findIndex((text) =>
        /^## Task Router\s*$/.test(text)
      );
      const listed: { name: string; line: number }[] = [];
      if (router === -1) return listed;
      let inList = false;
      for (let index = router + 1; index < lines.length; index++) {
        const text = lines[index] ?? "";
        if (text.startsWith("#")) break;
        if (!inList) {
          inList = text.trim() === "Rules, by area:";
          continue;
        }
        if (text.trim() === "") continue;
        let names: string;
        if (text.startsWith("- ")) names = text.slice(text.indexOf(":") + 1);
        else if (/^\s/.test(text)) names = text;
        else break;
        for (const name of names.split(",")) {
          if (name.trim()) listed.push({ name: name.trim(), line: index + 1 });
        }
      }
      return listed;
    };

    return ({ repo }) => {
      const rules = new Map<string, string>();
      for (const { file } of repo.guides) {
        const name = /^\.claude\/rules\/([^/]+)\.md$/.exec(file)?.[1];
        if (name) rules.set(name, file);
      }
      const root = repo.guides.find(({ file }) => file === "AGENTS.md");
      const listed = listedRules(root?.contents ?? "");
      const names = new Set(listed.map(({ name }) => name));

      const out: Violation[] = [];
      for (const [name, file] of rules) {
        if (names.has(name)) continue;
        out.push({
          file,
          line: 0,
          snippet: name,
          message: `Add ${name} to the Task Router in AGENTS.md, or, if it describes one feature, move it beside that feature's code.`
        });
      }
      for (const { name, line } of listed) {
        if (rules.has(name)) continue;
        out.push({
          file: "AGENTS.md",
          line,
          snippet: name,
          message: `AGENTS.md names the rule ${name}, which does not exist: delete the name, or point it at the rule's new name.`
        });
      }
      return out;
    };
  }
});
