// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Node } from "oxc-parser";
import { defineCheck, type Violation } from "../../check";
import { blankComments } from "../../sources/comments";
import { requestHandlingTypescript } from "../../sources/inputs";
import { declarationOf, parseTypescript, walk } from "../../sources/syntax";
import { lineOf } from "../../sources/text";

// Journal RLS stays module-wide on purpose (reports and close checks read it under other pages), so a
// journal read under another page's gate shows records to a person with None on Journal Entries. A
// function that reads journal records gates on Journal Entries itself, writes or locks them (a
// posting, a void), or has a reviewed entry in `journal-reads.json`. A gate set by a caller is not
// seen, so a building block read through one still needs its entry.
export const journalReadsReviewed = defineCheck({
  id: "journal-reads-reviewed",
  description:
    "A function that reads journal records gates on Journal Entries or has a reviewed entry in journal-reads.json",
  provenance: {
    deprecates:
      "a read of journal records under another page's gate, which RLS (module-wide) lets through",
    replacedBy:
      "gate the read on accounting.journalEntries, or add the function to ci/checks/src/conformance/authz/journal-reads.json with the reason",
    since: "2026-11-30",
    guards: {
      rule: ".claude/rules/authz-manifest.md",
      reason:
        "Journal Entries promises page-level hiding (exactReads) while RLS stays module-wide; an unreviewed read shows journal records to a person with None on the page"
    }
  },
  reads: {
    files: requestHandlingTypescript,
    reviewed: (
      root: string
    ): Record<string, Record<string, { reason: string; knownGap?: boolean }>> =>
      JSON.parse(
        readFileSync(
          join(root, "ci/checks/src/conformance/authz/journal-reads.json"),
          "utf8"
        )
      )
  },
  rule() {
    const LIST = "ci/checks/src/conformance/authz/journal-reads.json";
    const ROOTS = ["apps/erp/app/", "packages/ee/src/"];
    const TABLES = new Set([
      "journal",
      "journalLine",
      "journalLines",
      "journalEntries",
      "journalLineDimension"
    ]);
    // A call naming a journal table, or chained on one, that writes or locks it.
    const WRITES = new Set([
      "insertInto",
      "updateTable",
      "deleteFrom",
      "mergeInto",
      "insert",
      "update",
      "upsert",
      "delete",
      "forUpdate",
      "forNoKeyUpdate"
    ]);
    // A gate object keyed on the page, or the ledger drill-down's gate that spreads one.
    const GATE =
      /["']accounting\.journalEntries["']\s*:|\baccountLedgerPermission\b/;
    // An embed: `journalLine(`, `journal!inner(`, `journal:journalId(`.
    const EMBED = /(?:^|[\s,(])(?:(\w+):)?(\w+)(?:!\w+)?\s*\(/g;
    const JOURNAL_FK = /^(?:journal|\w+Journal)(?:Line)?Id$/;
    const SQL_READ =
      /\b(?:FROM|JOIN)\s+(?:"?public"?\s*\.\s*)?"?(journal|journalLine|journalLines|journalEntries|journalLineDimension)"?(?![\w"])/i;
    const SQL_WRITE =
      /^\s*(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:"?public"?\s*\.\s*)?"?(journal|journalLine|journalLineDimension)"?(?![\w"])/i;

    const stringOf = (node: Node | undefined): string | undefined => {
      if (node?.type === "Literal" && typeof node.value === "string")
        return node.value;
      if (node?.type === "TemplateLiteral")
        return node.quasis.map((q) => q.value.cooked ?? "").join(" ");
      return undefined;
    };
    const nameOf = (call: Node): string | undefined => {
      if (call.type !== "CallExpression") return undefined;
      const { callee } = call;
      if (callee.type === "Identifier") return callee.name;
      return callee.type === "MemberExpression" &&
        !callee.computed &&
        callee.property.type === "Identifier"
        ? callee.property.name
        : undefined;
    };

    /** The top-level function, class method or `const` a node sits in: its name and its node. */
    const scopeOf = (ancestors: Node[], node: Node) => {
      const top = ancestors[1] ?? node;
      const { node: decl } = declarationOf(top as never);
      if (decl.type === "FunctionDeclaration")
        return { name: decl.id?.name ?? "default", node: decl as Node };
      if (decl.type === "ClassDeclaration") {
        const cls = decl.id?.name ?? "default";
        const method = ancestors.find(
          (a) =>
            a.type === "MethodDefinition" || a.type === "PropertyDefinition"
        );
        if (
          (method?.type === "MethodDefinition" ||
            method?.type === "PropertyDefinition") &&
          method.key.type === "Identifier"
        )
          return { name: `${cls}.${method.key.name}`, node: method as Node };
        return { name: cls, node: decl as Node };
      }
      if (decl.type === "VariableDeclaration") {
        const declarator =
          ancestors.find(
            (a) =>
              a.type === "VariableDeclarator" &&
              decl.declarations.includes(a as never)
          ) ?? decl.declarations[0];
        if (
          declarator?.type === "VariableDeclarator" &&
          declarator.id.type === "Identifier"
        )
          return { name: declarator.id.name, node: declarator as Node };
      }
      return {
        name: top.type === "ExportDefaultDeclaration" ? "default" : "(module)",
        node: top
      };
    };

    return ({ files, reviewed }) => {
      const violations: Violation[] = [];
      const read = new Set<string>();
      for (const { file, contents } of files) {
        if (!ROOTS.some((root) => file.startsWith(root))) continue;
        if (!/journal/i.test(contents)) continue;
        const text = blankComments(contents);
        const sites: {
          fn: string;
          gated: boolean;
          line: number;
          what: string;
        }[] = [];
        const writers = new Set<string>();
        const add = (node: Node, ancestors: Node[], what: string) => {
          const scope = scopeOf(ancestors, node);
          sites.push({
            fn: scope.name,
            gated: GATE.test(text.slice(scope.node.start, scope.node.end)),
            // A method call is placed at its name (`.from`), not at the chain's start.
            line: lineOf(
              text,
              node.type === "CallExpression" &&
                node.callee.type === "MemberExpression"
                ? node.callee.property.start
                : node.start
            ),
            what
          });
        };
        walk(parseTypescript(file, text).program, (node, ancestors) => {
          if (node.type === "TaggedTemplateExpression") {
            const { tag } = node;
            const isSql =
              (tag.type === "Identifier" && tag.name === "sql") ||
              (tag.type === "MemberExpression" &&
                tag.object.type === "Identifier" &&
                tag.object.name === "sql");
            if (!isSql) return;
            const sql = node.quasi.quasis
              .map((q) => q.value.cooked ?? "")
              .join(" ? ")
              .replace(/--[^\n]*/g, "");
            if (SQL_WRITE.test(sql)) writers.add(scopeOf(ancestors, node).name);
            if (/^\s*(?:UPDATE|DELETE|INSERT)\b/i.test(sql)) return;
            const match = SQL_READ.exec(sql);
            if (match) add(node, ancestors, `sql\`… ${match[0]} …\``);
            return;
          }
          const name = nameOf(node);
          if (node.type !== "CallExpression" || !name) return;
          if (name === "rpc") {
            if (stringOf(node.arguments[0]) === "journalDimensionPivotLines")
              add(node, ancestors, '.rpc("journalDimensionPivotLines")');
            return;
          }
          if (name === "select") {
            const columns = stringOf(node.arguments[0]) ?? "";
            for (const m of columns.matchAll(EMBED)) {
              if (
                TABLES.has(m[2]!) ||
                JOURNAL_FK.test(m[2]!) ||
                TABLES.has(m[1] ?? "")
              ) {
                add(node, ancestors, `.select("… ${m[0].trim()}…")`);
                break;
              }
            }
            return;
          }
          const table = node.arguments
            .map(
              (a) =>
                stringOf(a as Node)
                  ?.trim()
                  .split(/\s+/)[0]
            )
            .find((t) => t !== undefined && TABLES.has(t));
          if (!table || name === "useRealtime") return;
          // The calls made on this one's result: `.update(…)`, `.forUpdate()`, `.select(…, { head: true })`.
          const chained = ancestors.filter(
            (a) =>
              a.type === "CallExpression" &&
              a.callee.type === "MemberExpression" &&
              a.callee.object.start <= node.start &&
              node.end <= a.callee.object.end
          );
          if ([node, ...chained].some((c) => WRITES.has(nameOf(c) ?? ""))) {
            writers.add(scopeOf(ancestors, node).name);
            return;
          }
          const headOnly = chained.some((c) => {
            const options =
              c.type === "CallExpression" ? c.arguments[1] : undefined;
            return (
              nameOf(c) === "select" &&
              options !== undefined &&
              /\bhead\s*:\s*true\b/.test(text.slice(options.start, options.end))
            );
          });
          if (!headOnly) add(node, ancestors, `${name}("${table}")`);
        });
        const reported = new Set<string>();
        for (const site of sites) {
          if (site.gated || writers.has(site.fn)) continue;
          read.add(`${file}\0${site.fn}`);
          if (reviewed[file]?.[site.fn] || reported.has(site.fn)) continue;
          reported.add(site.fn);
          violations.push({
            file,
            line: site.line,
            snippet: `${site.fn}: ${site.what}`,
            message: `${site.fn} reads journal records (${site.what}). RLS lets any Accounting page read them, but Journal Entries is exactReads. Gate it on { "accounting.journalEntries": "View" }, or add "${site.fn}" under "${file}" in ${LIST} with the reason a person without Journal Entries may see these rows.`
          });
        }
      }
      for (const [file, functions] of Object.entries(reviewed)) {
        for (const [fn, { reason }] of Object.entries(functions)) {
          const stale = !read.has(`${file}\0${fn}`);
          if (!stale && reason?.trim()) continue;
          violations.push({
            file: LIST,
            line: 0,
            snippet: `${file}: ${fn}`,
            message: stale
              ? `${LIST} lists ${fn} in ${file}, which reads no journal records now, writes them, or gates on Journal Entries. Remove the entry.`
              : `${LIST} lists ${fn} in ${file} with no reason. Say why a person without Journal Entries may see these rows.`
          });
        }
      }
      return violations;
    };
  }
});
