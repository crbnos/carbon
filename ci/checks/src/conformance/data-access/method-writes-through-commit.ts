// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { blankComments } from "../../sources/comments";
import { typescript } from "../../sources/inputs";
import { regionOf, topLevelRegions } from "../../sources/row-writes";

// Every planning write to an item, quote or job method goes through the
// commit engine, so it moves the method's revision and leaves history: a
// write that skips it lets an editor's commit land on rows it never saw
// (.ai/specs/2026-12-09-methods-editor-redesign.md). A write is allowed when
// its top-level function commits or stamps (`commitMethodChange`,
// `stampMethodRevision`, `stampMakeMethods`, `applyMethodWrites`, or a function of the file that
// only wraps one of them), when every caller in the file is allowed (a copy's
// helper, run in the stamping caller's transaction), when the floor writes
// it (`// execution-state write` on the line above the statement), or when the
// statement deletes rows of a method the same transaction deletes
// (`// deleted with its method`: its history goes with it). A write whose
// table is not a literal (`updateTable(table)`, `.from(table as "jobOperation")`)
// counts as a method write when its function names a method table in a
// string: a parameter typed `"jobOperation" | "methodOperation"`, a const or a
// cast. Comments do not count as an engine call.

const ROWS = [
  "Operation",
  "OperationStep",
  "OperationStepSlide",
  "OperationParameter",
  "OperationTool",
  "OperationToolStep",
  "Material",
  "MaterialStep",
  "MaterialUse"
];
export const METHOD_TABLES = new Set([
  ...["method", "quote", "job"].flatMap((root) =>
    ROWS.map((row) => `${root}${row}`)
  ),
  // An item method's corrections are rows of its routing document.
  "methodCorrection",
  "methodCorrectionTrigger"
]);

// Kysely takes an alias in the table string: `updateTable("jobOperation as o")`.
const TABLE = /["'`]([a-z][A-Za-z]+)(?:\s+as\s+[A-Za-z_$][\w$]*)?["'`]/.source;
const BUILDER = new RegExp(
  `\\b(?:insertInto|updateTable|deleteFrom)\\s*\\(\\s*${TABLE}`,
  "g"
);
const CLIENT = new RegExp(
  `\\.from\\s*\\(\\s*${TABLE}\\s*\\)\\s*\\.(?:insert|update|upsert|delete)\\s*\\(`,
  "g"
);
// The table argument is an expression, not a literal: `updateTable(t)`.
const EXPRESSION = /([A-Za-z_$][\w$.]*(?:\s+as\s+["'`][A-Za-z]+["'`])?)/.source;
const BUILDER_EXPRESSION = new RegExp(
  `\\b(?:insertInto|updateTable|deleteFrom)\\s*\\(\\s*${EXPRESSION}\\s*[,)]`,
  "g"
);
const CLIENT_EXPRESSION = new RegExp(
  `\\.from\\s*\\(\\s*${EXPRESSION}\\s*\\)\\s*\\.(?:insert|update|upsert|delete)\\s*\\(`,
  "g"
);
// SQL in any case, with `ONLY` and a quoted or bare `public` schema.
const RAW =
  /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:ONLY\s+)?(?:"?public"?\.)?"([a-z][A-Za-z]+)"/gi;
const NAMED = /["'`]([a-z][A-Za-z]+)["'`]/g;
const ENGINE =
  /\b(?:commitMethodChange|stampMethodRevision|stampMakeMethods|applyMethodWrites)\s*\(/;
const MARKER = "// execution-state write";
const DELETED = "// deleted with its method";

export const methodWritesThroughCommit = defineCheck({
  files: typescript,
  id: "method-writes-through-commit",
  description:
    "A write to an item, quote or job method table runs through the commit engine (commitMethodChange / stampMethodRevision) or is marked `// execution-state write`.",
  provenance: {
    deprecates:
      "per-row upserts and deletes of method rows (upsertMethodOperationStep, deleteJobOperationTool, …) that changed a method without a revision",
    replacedBy:
      "commitMethodRows / commitMethodChange for a change, stampMethodRevision in a bulk copy or sync",
    incidents: ["42f8fc73fd29"]
  },
  rule() {
    return (file, contents) => {
      if (/\.test\.tsx?$/.test(file) || file.startsWith("tests/")) return [];
      // Demo data builds methods no one has edited yet: revision 0 is right.
      if (/^packages\/database\/src\/(?:datasets\/|seed)/.test(file)) return [];
      const regions = topLevelRegions(contents);
      // `// later: stampMethodRevision(db)` is not a stamp.
      const code = blankComments(contents);
      const bodies = regions.map((r) => code.slice(r.start, r.end));
      // The method table a function names in a string, for a write whose
      // table is an expression.
      const named = bodies.map(
        (body) =>
          Array.from(body.matchAll(NAMED), (m) => m[1]!).find((name) =>
            METHOD_TABLES.has(name)
          ) ?? null
      );
      const expressionTable = (at: number, expression: string) => {
        const cast = /as\s+["'`]([A-Za-z]+)["'`]$/.exec(expression)?.[1];
        if (cast && METHOD_TABLES.has(cast)) return cast;
        const i = regions.findIndex((r) => at >= r.start && at < r.end);
        return i === -1 ? null : named[i]!;
      };
      const expressionWrites = [BUILDER_EXPRESSION, CLIENT_EXPRESSION].flatMap(
        (pattern) =>
          [...contents.matchAll(pattern)].flatMap((m) => {
            const table = expressionTable(m.index ?? 0, m[1]!);
            return table
              ? [{ at: m.index ?? 0, table, expression: m[1]! }]
              : [];
          })
      );
      const writes = [
        ...[BUILDER, CLIENT, RAW].flatMap((pattern) =>
          [...contents.matchAll(pattern)].flatMap((m) =>
            METHOD_TABLES.has(m[1]!) ? [m.index ?? 0] : []
          )
        ),
        ...expressionWrites.map((w) => w.at)
      ];
      const callees = bodies.map(
        (body) =>
          new Set(
            Array.from(
              body.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g),
              (m) => m[1]!
            )
          )
      );
      const calls = (i: number, names: Set<string>) =>
        [...callees[i]!].some((name) => names.has(name));
      const writesRows = regions.map((r) =>
        writes.some((at) => at >= r.start && at < r.end)
      );
      // A wrapper stamps (itself or through a wrapper) and writes no row.
      const wrappers = new Set<string>();
      for (let grew = true; grew;) {
        grew = false;
        regions.forEach((r, i) => {
          if (wrappers.has(r.name) || writesRows[i]) return;
          if (ENGINE.test(bodies[i]!) || calls(i, wrappers)) {
            wrappers.add(r.name);
            grew = true;
          }
        });
      }
      const allowed = new Set(
        regions
          .filter((_, i) => ENGINE.test(bodies[i]!) || calls(i, wrappers))
          .map((r) => r.name)
      );
      // A helper is covered when it has callers here and every one is allowed.
      for (let grew = true; grew;) {
        grew = false;
        for (const r of regions) {
          if (allowed.has(r.name)) continue;
          const callers = regions.filter(
            (c, i) => c.name !== r.name && callees[i]!.has(r.name)
          );
          if (callers.length > 0 && callers.every((c) => allowed.has(c.name))) {
            allowed.add(r.name);
            grew = true;
          }
        }
      }
      const lines = contents.split("\n");
      const lineAt = (index: number) =>
        contents.slice(0, index).split("\n").length;
      const violations: Violation[] = [];
      const check = (
        index: number,
        table: string,
        anchor: number,
        written = table
      ) => {
        if (!METHOD_TABLES.has(table)) return;
        const region = regionOf(regions, index);
        if (region && allowed.has(region.name)) return;
        // The marker sits above the write's line or above its statement.
        const marked = [lineAt(index), lineAt(anchor)].some((line) =>
          [lines[line - 1], lines[line - 2]].some(
            (text) => text?.includes(MARKER) || text?.includes(DELETED)
          )
        );
        if (marked) return;
        violations.push({
          file,
          line: lineAt(index),
          snippet: `${region?.name ?? "?"}: ${written}`,
          message: `${written} is written outside the method commit engine: build a changeset and call commitMethodRows / commitMethodChange, stamp a bulk copy with stampMethodRevision, or mark a floor write \`${MARKER}\`.`
        });
      };
      // A chain's statement starts at its receiver: the marker sits above it.
      const statementOf = (at: number) => {
        const start = contents.lastIndexOf("\n", at - 1);
        const receiver = /^\s*\./.test(contents.slice(start + 1, at + 1))
          ? contents.lastIndexOf("\n", contents.lastIndexOf("await", at) - 1) +
            1
          : at;
        return Math.min(at, receiver);
      };
      for (const pattern of [BUILDER, CLIENT]) {
        for (const m of contents.matchAll(pattern)) {
          const at = m.index ?? 0;
          check(at, m[1]!, statementOf(at));
        }
      }
      for (const w of expressionWrites) {
        check(w.at, w.table, statementOf(w.at), `${w.expression} (${w.table})`);
      }
      for (const m of contents.matchAll(RAW)) {
        const at = m.index ?? 0;
        // The template's opening backtick: `sql` may carry a type argument.
        const template = contents.lastIndexOf("`", at);
        check(at, m[1]!, template >= 0 ? template : at);
      }
      return violations;
    };
  }
});
