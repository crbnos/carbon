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
// function that reads journal records gates on Journal Entries, writes or locks them (a posting, a
// void), is called only by functions that gate on it (directly or through their own callers, matched
// by name in the ERP and ee), or is listed in `journal-reads.json`.
export const journalReadsReviewed = defineCheck({
  id: "journal-reads-reviewed",
  description:
    "A function that reads journal records gates on Journal Entries or has a reviewed entry in journal-reads.json",
  provenance: {
    deprecates:
      "a read of journal records under another page's gate, which RLS (module-wide) lets through",
    replacedBy:
      "gate the read, or every caller of it, on Permissions.Accounting.JournalEntries, or list the function in ci/checks/src/conformance/authz/journal-reads.json",
    since: "2026-11-30",
    guards: {
      rule: ".claude/rules/authz-manifest.md",
      reason:
        "Journal Entries promises page-level hiding (exactReads) while RLS stays module-wide; an unreviewed read shows journal records to a person with None on the page"
    }
  },
  reads: {
    files: requestHandlingTypescript,
    // The reviewed reads: the functions of each file.
    reviewed: (root: string): Record<string, string[]> =>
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
    /** A function's gate and the names it calls, to judge the functions it calls. */
    type Caller = {
      file: string;
      name: string;
      gated: boolean;
      calls: Set<string>;
    };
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
     * Where a file reads journal records, the functions in it that write or lock them, and each
     * function's gate and calls. `text` is the file with its comments blanked.
     */
    function journalSites(
      file: string,
      text: string
    ): { sites: Site[]; writers: Set<string>; callers: Caller[] } {
      const sites: Site[] = [];
      const writers = new Set<string>();
      const callers = new Map<string, Caller>();
      for (const statement of parseTypescript(file, text).program.body) {
        for (const { node: part, scope, skip } of partsOf(statement)) {
          const gated = GATE.test(text.slice(scope.node.start, scope.node.end));
          const caller = callers.get(scope.name) ?? {
            file,
            name: scope.name,
            gated,
            calls: new Set<string>()
          };
          callers.set(scope.name, caller);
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
            // A call through `api.<module>.<op>` runs the operation, which checks its own gate.
            let root: Node =
              node.type === "CallExpression" ? node.callee : node;
            while (root.type === "MemberExpression") root = root.object;
            const called = nameOf(node);
            if (called && !(root.type === "Identifier" && root.name === "api"))
              caller.calls.add(called);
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
      return { sites, writers, callers: [...callers.values()] };
    }

    /**
     * Each unlisted read, once per function, then each listed function that reads nothing now
     * or no longer needs its entry. `reads` are the sites no gate covers.
     */
    function reconcile(
      reads: readonly Site[],
      reviewed: Record<string, string[]>
    ): Violation[] {
      const violations: Violation[] = [];
      const read = new Set<string>();
      for (const site of reads) {
        const key = `${site.file}\0${site.fn}`;
        if (read.has(key)) continue;
        read.add(key);
        if (reviewed[site.file]?.includes(site.fn)) continue;
        violations.push({
          file: site.file,
          line: site.line,
          snippet: `${site.fn}: ${site.what}`,
          message: `${site.fn} reads journal records (${site.what}). RLS lets any Accounting page read them, but Journal Entries is exactReads. Gate it, or every function that calls it, on Permissions.Accounting.JournalEntries.View, or list "${site.fn}" under "${site.file}" in ${LIST} when a person without Journal Entries may see these rows.`
        });
      }
      for (const [file, functions] of Object.entries(reviewed)) {
        for (const fn of functions) {
          if (read.has(`${file}\0${fn}`)) continue;
          violations.push({
            file: LIST,
            line: 0,
            snippet: `${file}: ${fn}`,
            message: `${LIST} lists ${fn} in ${file}, which reads no journal records now, writes them, or is gated on Journal Entries, itself or by its callers. Remove the entry.`
          });
        }
      }
      return violations;
    }

    return ({ files, reviewed }) => {
      const sources = files.filter(
        ({ file }) =>
          ROOTS.some((root) => file.startsWith(root)) &&
          !/\.test\.tsx?$/.test(file)
      );
      const analyzed = new Map<string, ReturnType<typeof journalSites>>();
      const analyze = (file: string, contents: string) => {
        let found = analyzed.get(file);
        if (!found) {
          found = journalSites(file, blankComments(contents));
          analyzed.set(file, found);
        }
        return found;
      };
      // The names each file calls, read cheaply to pick the files to parse for a function's callers.
      const named = sources.map(({ file, contents }) => ({
        file,
        contents,
        names: new Set(contents.match(/[A-Za-z_$][\w$]*(?=\s*\()/g))
      }));
      const callersOf = (fn: string) =>
        named
          .filter(({ names }) => names.has(fn))
          .flatMap(({ file, contents }) => analyze(file, contents).callers)
          .filter((caller) => caller.calls.has(fn));
      // Every caller gates on Journal Entries, or is itself called only by ones that do.
      const coveredByKey = new Map<string, boolean>();
      const covered = (fn: string, seen: Set<string>): boolean => {
        const callers = callersOf(fn.split(".").pop() ?? fn).filter(
          (caller) => !seen.has(`${caller.file}\0${caller.name}`)
        );
        return (
          callers.length > 0 &&
          callers.every(
            (caller) =>
              caller.gated ||
              covered(
                caller.name,
                new Set([...seen, `${caller.file}\0${caller.name}`])
              )
          )
        );
      };

      const coveredSite = ({ file, fn }: Site) => {
        const key = `${file}\0${fn}`;
        if (!coveredByKey.has(key))
          coveredByKey.set(key, covered(fn, new Set([key])));
        return coveredByKey.get(key);
      };

      const reads: Site[] = [];
      for (const { file, contents } of sources) {
        if (!/journal/i.test(contents)) continue;
        const { sites, writers } = analyze(file, contents);
        reads.push(
          ...sites.filter(
            (site) => !site.gated && !writers.has(site.fn) && !coveredSite(site)
          )
        );
      }
      return reconcile(reads, reviewed);
    };
  }
});
