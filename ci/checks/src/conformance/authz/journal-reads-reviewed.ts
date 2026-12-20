// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Node as SqlNode } from "libpg-query";
import type { Directive, Node, Statement } from "oxc-parser";
import { defineCheck, type Violation } from "../../check";
import { blankComments } from "../../sources/comments";
import { requestHandlingTypescript } from "../../sources/inputs";
import { nodesIn, sqlFragments } from "../../sources/sql";
import { declarationOf, parseTypescript, walk } from "../../sources/syntax";
import { lineOf } from "../../sources/text";

// Journal RLS stays module-wide on purpose (reports and close checks read it under other pages), so a
// journal read under another page's gate shows records to a person with None on Journal Entries. A
// function that reads journal records gates on Journal Entries itself, writes or locks them (a
// posting, a void), or has a reviewed entry in `journal-reads.json`. A gate set by a caller is not
// seen, so a building block read through one still needs its entry, and its reason says only what
// the function does with the rows: a caller's gate named there would go stale unseen.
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
    // The reviewed reads: by file, then function, the reason.
    reviewed: (
      root: string
    ): Record<string, Record<string, { reason: string }>> =>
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
    // The views (`journalLines`, `journalEntries`) are read, never written.
    const WRITABLE_TABLES = ["journal", "journalLine", "journalLineDimension"];
    const TABLES = new Set([
      ...WRITABLE_TABLES,
      "journalLines",
      "journalEntries"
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
    // A gate on the page (`Permissions.Accounting.JournalEntries`, or a literal
    // keyed on it), or the journal-line read gate that spreads one.
    const GATE =
      /["']accounting\.journalEntries["']\s*:|\bPermissions\.Accounting\.JournalEntries\b|\bjournalLinesReadGate\b/;
    // An embed: `journalLine(`, `journal!inner(`, `journal:journalId(`.
    const EMBED = /(?:^|[\s,(])(?:(\w+):)?(\w+)(?:!\w+)?\s*\(/g;
    const JOURNAL_FK = /^(?:journal|\w+Journal)(?:Line)?Id$/;

    /**
     * The statements of a sql`` template. A hole is read as a parameter; failing that, one hole
     * at a time as nothing (an optional clause), a subquery or a row, and the whole as an
     * expression (`EXISTS (…)`, `CASE …`) after `SELECT`.
     */
    const sqlStatements = (quasis: string[]) => {
      for (const prefix of ["", "SELECT "]) {
        for (let hole = -1; hole < quasis.length - 1; hole++) {
          for (const fill of hole < 0 ? [""] : ["", "(SELECT 1)", "(1)"]) {
            const text = quasis.reduce(
              (sql, next, i) =>
                `${sql}${i - 1 === hole ? fill : `$${i}`}${next}`
            );
            const statements = sqlFragments(prefix + text).flatMap(
              (fragment) => fragment.statements
            );
            if (statements.length > 0) return statements;
          }
        }
      }
      return [];
    };
    // A journal relation, unqualified or in `public`.
    const journalRelation = (node: SqlNode) =>
      "RangeVar" in node &&
      TABLES.has(node.RangeVar.relname ?? "") &&
      (node.RangeVar.schemaname ?? "public") === "public"
        ? node.RangeVar
        : undefined;

    type Scope = { name: string; node: Node };
    type Site = {
      file: string;
      fn: string;
      gated: boolean;
      line: number;
      what: string;
    };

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

    /**
     * The parts of a top-level statement, each with the scope its reads count against: the
     * function, the class method or the `const` they sit in. A class's own part skips its body,
     * whose members are parts of their own.
     */
    const partsOf = (
      statement: Directive | Statement
    ): { node: Node; scope: Scope; skip?: Node }[] => {
      const { node: decl } = declarationOf(statement);
      if (decl.type === "FunctionDeclaration")
        return [
          {
            node: statement,
            scope: { name: decl.id?.name ?? "default", node: decl }
          }
        ];
      if (decl.type === "ClassDeclaration") {
        const cls: Scope = { name: decl.id?.name ?? "default", node: decl };
        return [
          { node: statement, scope: cls, skip: decl.body },
          ...decl.body.body.map((member) => ({
            node: member,
            scope:
              (member.type === "MethodDefinition" ||
                member.type === "PropertyDefinition") &&
              member.key.type === "Identifier"
                ? { name: `${cls.name}.${member.key.name}`, node: member }
                : cls
          }))
        ];
      }
      const module: Scope = {
        name:
          statement.type === "ExportDefaultDeclaration"
            ? "default"
            : "(module)",
        node: statement
      };
      if (decl.type === "VariableDeclaration")
        return decl.declarations.map((declarator) => ({
          node: declarator,
          scope:
            declarator.id.type === "Identifier"
              ? { name: declarator.id.name, node: declarator }
              : module
        }));
      return [{ node: statement, scope: module }];
    };

    /**
     * Where a file reads journal records, and the functions in it that write or lock them.
     * `text` is the file with its comments blanked.
     */
    function journalSites(
      file: string,
      text: string
    ): { sites: Site[]; writers: Set<string> } {
      const sites: Site[] = [];
      const writers = new Set<string>();
      for (const statement of parseTypescript(file, text).program.body) {
        for (const { node: part, scope, skip } of partsOf(statement)) {
          const gated = GATE.test(text.slice(scope.node.start, scope.node.end));
          const add = (node: Node, what: string) =>
            sites.push({
              file,
              fn: scope.name,
              gated,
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
          walk(part, (node, ancestors) => {
            if (node === skip) return false;
            if (node.type === "TaggedTemplateExpression") {
              const { tag } = node;
              const isSql =
                (tag.type === "Identifier" && tag.name === "sql") ||
                (tag.type === "MemberExpression" &&
                  tag.object.type === "Identifier" &&
                  tag.object.name === "sql");
              if (!isSql) return;
              const quasis = node.quasi.quasis.map((q) => q.value.cooked ?? "");
              // The first journal relation a statement reads, as written: `FROM "journal"`.
              let read: { at: number; what: string } | undefined;
              for (const { node: statement } of sqlStatements(quasis)) {
                const written =
                  ("InsertStmt" in statement && statement.InsertStmt) ||
                  ("UpdateStmt" in statement && statement.UpdateStmt) ||
                  ("DeleteStmt" in statement && statement.DeleteStmt);
                if (written) {
                  const relation = written.relation;
                  if (
                    relation &&
                    WRITABLE_TABLES.includes(relation.relname ?? "")
                  )
                    writers.add(scope.name);
                  continue;
                }
                for (const { node: found, parent } of nodesIn(statement)) {
                  const relation = journalRelation(found);
                  const at = relation?.location ?? 0;
                  if (!relation || (read && read.at <= at)) continue;
                  const joined =
                    parent && "JoinExpr" in parent.node
                      ? parent.node.JoinExpr.rarg === found
                      : false;
                  read = {
                    at,
                    what: `sql\`… ${joined ? "JOIN" : "FROM"} "${relation.relname}" …\``
                  };
                }
              }
              if (read) add(node, read.what);
              return;
            }
            const name = nameOf(node);
            if (node.type !== "CallExpression" || !name) return;
            if (name === "rpc") {
              if (stringOf(node.arguments[0]) === "journalDimensionPivotLines")
                add(node, '.rpc("journalDimensionPivotLines")');
              return;
            }
            if (name === "select") {
              const columns = stringOf(node.arguments[0]) ?? "";
              for (const [embed, alias = "", table = ""] of columns.matchAll(
                EMBED
              )) {
                if (
                  TABLES.has(table) ||
                  JOURNAL_FK.test(table) ||
                  TABLES.has(alias)
                ) {
                  add(node, `.select("… ${embed.trim()}…")`);
                  break;
                }
              }
              return;
            }
            const table = node.arguments
              .map((a) => stringOf(a)?.trim().split(/\s+/)[0])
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
              writers.add(scope.name);
              return;
            }
            const headOnly = chained.some((c) => {
              const options =
                c.type === "CallExpression" ? c.arguments[1] : undefined;
              return (
                nameOf(c) === "select" &&
                options !== undefined &&
                /\bhead\s*:\s*true\b/.test(
                  text.slice(options.start, options.end)
                )
              );
            });
            if (!headOnly) add(node, `${name}("${table}")`);
          });
        }
      }
      return { sites, writers };
    }

    /**
     * Each unreviewed read, once per function, then each reviewed entry that reads nothing now
     * or gives no reason. `reads` are the sites that neither gate nor write.
     */
    function reconcile(
      reads: readonly Site[],
      reviewed: Record<string, Record<string, { reason: string }>>
    ): Violation[] {
      const violations: Violation[] = [];
      const read = new Set<string>();
      for (const site of reads) {
        const key = `${site.file}\0${site.fn}`;
        if (read.has(key)) continue;
        read.add(key);
        if (reviewed[site.file]?.[site.fn]) continue;
        violations.push({
          file: site.file,
          line: site.line,
          snippet: `${site.fn}: ${site.what}`,
          message: `${site.fn} reads journal records (${site.what}). RLS lets any Accounting page read them, but Journal Entries is exactReads. Gate it on { "accounting.journalEntries": "View" }, or add "${site.fn}" under "${site.file}" in ${LIST} with the reason a person without Journal Entries may see these rows.`
        });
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
    }

    return ({ files, reviewed }) => {
      const reads: Site[] = [];
      for (const { file, contents } of files) {
        if (!ROOTS.some((root) => file.startsWith(root))) continue;
        if (!/journal/i.test(contents)) continue;
        const { sites, writers } = journalSites(file, blankComments(contents));
        reads.push(
          ...sites.filter((site) => !site.gated && !writers.has(site.fn))
        );
      }
      return reconcile(reads, reviewed);
    };
  }
});
