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
// journal read under another page's gate shows records to a person with None on Journal Entries. Each
// such reader needs a reviewed entry in `journal-reads.json`; a function that also writes journal
// records (a posting or a void), or locks them to write them, needs none.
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
    const PIVOT_RPC = "journalDimensionPivotLines";
    // Calls whose first argument names the table read.
    const FROM_CALLS = new Set([
      "from",
      "selectFrom",
      "innerJoin",
      "leftJoin",
      "rightJoin",
      "fullJoin",
      "crossJoin"
    ]);
    // Calls that name a journal table and do not read it.
    const NOT_READS = new Set([
      "insertInto",
      "updateTable",
      "deleteFrom",
      "mergeInto",
      "useRealtime",
      "rpc"
    ]);
    const KYSELY_WRITES = new Set([
      "insertInto",
      "updateTable",
      "deleteFrom",
      "mergeInto"
    ]);
    const SUPABASE_WRITES = new Set(["insert", "update", "upsert", "delete"]);
    const KYSELY_LOCKS = new Set(["forUpdate", "forNoKeyUpdate"]);
    // An embed: `journalLine(`, `journal!inner(`, `journal:journalId(`.
    const EMBED = /(?:^|[\s,(])(?:(\w+):)?(\w+)(?:!\w+)?\s*\(/g;
    const JOURNAL_FK = /^(?:journal|\w+Journal)(?:Line)?Id$/;
    const SQL_READ =
      /\b(?:FROM|JOIN)\s+(?:"?public"?\s*\.\s*)?"?(journal|journalLine|journalLines|journalEntries|journalLineDimension)"?(?![\w"])/i;
    const SQL_WRITE =
      /^\s*(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:"?public"?\s*\.\s*)?"?(journal|journalLine|journalLineDimension)"?(?![\w"])/i;

    const stringOf = (node: Node | undefined): string | undefined => {
      if (!node) return undefined;
      if (node.type === "Literal" && typeof node.value === "string")
        return node.value;
      if (node.type === "TemplateLiteral")
        return node.quasis.map((q) => q.value.cooked ?? "").join(" ");
      return undefined;
    };

    /** The table a `.from("journal as j")` names: its first word. */
    const tableOf = (node: Node | undefined) =>
      stringOf(node)?.trim().split(/\s+/)[0];

    const calleeName = (node: Node): string | undefined => {
      if (node.type !== "CallExpression") return undefined;
      const callee = node.callee;
      if (callee.type === "Identifier") return callee.name;
      if (
        callee.type === "MemberExpression" &&
        !callee.computed &&
        callee.property.type === "Identifier"
      )
        return callee.property.name;
      return undefined;
    };

    /** The innermost call of a method chain: `selectFrom` in `db.selectFrom(…).innerJoin(…)`. */
    const chainRoot = (call: Node): string | undefined => {
      let node: Node = call;
      let name = calleeName(node);
      while (
        node.type === "CallExpression" &&
        node.callee.type === "MemberExpression"
      ) {
        const inner: Node = node.callee.object;
        if (inner.type !== "CallExpression") break;
        node = inner;
        name = calleeName(node) ?? name;
      }
      return name;
    };

    /** The method calls made on `call`'s result, in order, with their first argument. */
    const chainAbove = (call: Node, ancestors: Node[]) => {
      const out: { name: string; call: Node & { type: "CallExpression" } }[] =
        [];
      let current: Node = call;
      for (let i = ancestors.length - 1; i >= 1; i--) {
        const member = ancestors[i]!;
        if (
          member.type === "MemberExpression" &&
          member.object === current &&
          !member.computed &&
          member.property.type === "Identifier"
        ) {
          const next = ancestors[i - 1]!;
          if (next.type === "CallExpression" && next.callee === member) {
            out.push({ name: member.property.name, call: next });
            current = next;
            i--;
            continue;
          }
          break;
        }
        if (
          (member.type === "ChainExpression" ||
            member.type === "TSNonNullExpression" ||
            member.type === "TSAsExpression" ||
            member.type === "TSSatisfiesExpression" ||
            member.type === "ParenthesizedExpression") &&
          member.expression === current
        ) {
          current = member;
          continue;
        }
        break;
      }
      return out;
    };

    /** A supabase-js write that selects only `id` back, or a `head: true` count. */
    const returnsNoRows = (chain: ReturnType<typeof chainAbove>) => {
      const select = chain.find(({ name }) => name === "select")?.call;
      const options = select?.arguments[1];
      if (
        options?.type === "ObjectExpression" &&
        options.properties.some(
          (p) =>
            p.type === "Property" &&
            p.key.type === "Identifier" &&
            p.key.name === "head" &&
            p.value.type === "Literal" &&
            p.value.value === true
        )
      )
        return true;
      if (!chain.some(({ name }) => SUPABASE_WRITES.has(name))) return false;
      if (!select) return true;
      const columns = stringOf(select.arguments[0])?.replace(/\s+/g, "");
      return columns === undefined || columns === "id";
    };

    /** The name of the top-level declaration `ancestors` lead through. */
    const functionName = (ancestors: Node[], node: Node): string => {
      const top = ancestors[1] ?? node;
      const { node: declaration } = declarationOf(top as never);
      if (declaration.type === "FunctionDeclaration")
        return declaration.id?.name ?? "default";
      if (declaration.type === "ClassDeclaration") {
        const method = ancestors.find(
          (a) =>
            (a.type === "MethodDefinition" ||
              a.type === "PropertyDefinition") &&
            a.key.type === "Identifier"
        );
        const className = declaration.id?.name ?? "default";
        return method &&
          (method.type === "MethodDefinition" ||
            method.type === "PropertyDefinition") &&
          method.key.type === "Identifier"
          ? `${className}.${method.key.name}`
          : className;
      }
      if (declaration.type === "VariableDeclaration") {
        const declarator =
          ancestors.find(
            (a) =>
              a.type === "VariableDeclarator" &&
              declaration.declarations.includes(a as never)
          ) ?? declaration.declarations[0];
        if (
          declarator?.type === "VariableDeclarator" &&
          declarator.id.type === "Identifier"
        )
          return declarator.id.name;
      }
      if (top.type === "ExportDefaultDeclaration") return "default";
      return "(module)";
    };

    type Site = { file: string; fn: string; line: number; what: string };

    /** Every read of journal records in one file, and the functions that write them. */
    function sitesIn(
      file: string,
      contents: string
    ): { sites: Site[]; writers: Set<string> } {
      const sites: Site[] = [];
      const writers = new Set<string>();
      if (!/journal/i.test(contents)) return { sites, writers };
      const text = contents;
      // A method call is placed at its name (`.from`), not at the chain's start.
      const add = (node: Node, ancestors: Node[], what: string) =>
        sites.push({
          file,
          fn: functionName(ancestors, node),
          line: lineOf(
            text,
            node.type === "CallExpression" &&
              node.callee.type === "MemberExpression"
              ? node.callee.property.start
              : node.start
          ),
          what
        });
      walk(
        parseTypescript(file, blankComments(contents)).program,
        (node, ancestors) => {
          if (node.type === "TaggedTemplateExpression") {
            const tag = node.tag;
            const named =
              (tag.type === "Identifier" && tag.name === "sql") ||
              (tag.type === "MemberExpression" &&
                tag.object.type === "Identifier" &&
                tag.object.name === "sql");
            if (!named) return;
            const sql = node.quasi.quasis
              .map((q) => q.value.cooked ?? "")
              .join(" ? ")
              .replace(/--[^\n]*/g, "");
            if (SQL_WRITE.test(sql)) writers.add(functionName(ancestors, node));
            if (/^\s*(?:UPDATE|DELETE|INSERT)\b/i.test(sql)) return;
            const match = SQL_READ.exec(sql);
            if (match) add(node, ancestors, `sql\`… ${match[0]} …\``);
            return;
          }
          if (node.type !== "CallExpression") return;
          const name = calleeName(node);
          if (name === undefined) return;

          if (name === "rpc") {
            if (stringOf(node.arguments[0]) === PIVOT_RPC)
              add(node, ancestors, `.rpc("${PIVOT_RPC}")`);
            return;
          }

          if (name === "select") {
            const columns = stringOf(node.arguments[0]);
            if (!columns || !/journal/i.test(columns)) return;
            for (const m of columns.matchAll(EMBED)) {
              const [alias, target] = [m[1], m[2] ?? ""];
              if (
                TABLES.has(target) ||
                JOURNAL_FK.test(target) ||
                (alias !== undefined && TABLES.has(alias))
              ) {
                add(node, ancestors, `.select("… ${m[0].trim()}…")`);
                break;
              }
            }
            return;
          }

          if (KYSELY_WRITES.has(name)) {
            if (TABLES.has(tableOf(node.arguments[0]) ?? ""))
              writers.add(functionName(ancestors, node));
            return;
          }

          if (FROM_CALLS.has(name)) {
            const table = tableOf(node.arguments[0]);
            if (!table || !TABLES.has(table)) return;
            if (KYSELY_WRITES.has(chainRoot(node) ?? "")) return;
            if (
              name === "selectFrom" &&
              chainAbove(node, ancestors).some(({ name }) =>
                KYSELY_LOCKS.has(name)
              )
            ) {
              writers.add(functionName(ancestors, node));
              return;
            }
            const chain = name === "from" ? chainAbove(node, ancestors) : [];
            if (chain.some(({ name }) => SUPABASE_WRITES.has(name)))
              writers.add(functionName(ancestors, node));
            if (name === "from" && returnsNoRows(chain)) return;
            add(node, ancestors, `${name}("${table}")`);
            return;
          }

          if (NOT_READS.has(name)) return;
          const table = node.arguments
            .map((argument) => tableOf(argument as Node))
            .find((value) => value !== undefined && TABLES.has(value));
          if (table) add(node, ancestors, `${name}(…, "${table}", …)`);
        }
      );
      return { sites, writers };
    }

    return ({ files, reviewed }) => {
      const violations: Violation[] = [];
      const read = new Set<string>();
      for (const { file, contents } of files) {
        if (!ROOTS.some((root) => file.startsWith(root))) continue;
        const reported = new Set<string>();
        const { sites, writers } = sitesIn(file, contents);
        for (const site of sites) {
          if (writers.has(site.fn)) continue;
          read.add(`${file}\0${site.fn}`);
          if (reviewed[file]?.[site.fn] || reported.has(site.fn)) continue;
          reported.add(site.fn);
          violations.push({
            file,
            line: site.line,
            snippet: `${site.fn}: ${site.what}`,
            message: `${site.fn} reads journal records (${site.what}). RLS lets any Accounting page read them, but Journal Entries is exactReads. Gate the function, or every caller, on { "accounting.journalEntries": "View" }, or add "${site.fn}" under "${file}" in ${LIST} with the reason a person without Journal Entries may see these rows.`
          });
        }
      }
      for (const [file, functions] of Object.entries(reviewed)) {
        for (const fn of Object.keys(functions)) {
          if (read.has(`${file}\0${fn}`)) continue;
          violations.push({
            file: LIST,
            line: 0,
            snippet: `${file}: ${fn}`,
            message: `${LIST} lists ${fn} in ${file}, which reads no journal records now, or also writes them (a posting needs no entry). Remove the entry.`
          });
        }
      }
      return violations;
    };
  }
});
