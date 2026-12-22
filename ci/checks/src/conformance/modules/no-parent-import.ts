// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dirname, join, normalize } from "node:path";
import { defineCheck, type Violation } from "../../check";
import { parseTypescript, walk } from "../../sources/syntax";
import { lineOf } from "../../sources/text";
import { loadTypescriptFiles } from "../../sources/typescript";

/*
 * App code imports app code through its path alias: `~/modules/sales/
 * sales.models` in the ERP, `#/services/traveler.server` in the MES, never
 * `../../sales.models` (coding-conventions). A parent path breaks when the
 * importing file moves, and hides which module it reaches into. A sibling
 * import (`./SalesOrderForm`) stays allowed, and so does a path that leaves
 * the app (a test reading `scripts/`), which has no alias.
 */
const APPS = [
  { dir: "apps/erp/app", alias: "~/" },
  { dir: "apps/mes/app", alias: "#/" }
];

export const noParentImport = defineCheck({
  id: "no-parent-import",
  description:
    "ERP and MES code imports app code through ~/ and #/, never a ../ path",
  provenance: {
    deprecates: "parent-relative imports (../) inside the ERP and MES apps",
    replacedBy: "the ~/ (ERP) and #/ (MES) path aliases",
    since: "2026-12-21",
    guards: {
      rule: ".claude/rules/coding-conventions.md",
      reason:
        "about 1,600 ../ imports had grown with no check, and a review asked why the branch's new code did not use the aliases"
    }
  },
  files: (root: string) =>
    loadTypescriptFiles(
      root,
      APPS.map((app) => app.dir)
    ),
  rule() {
    return (file, contents) => {
      if (!contents.includes('"../') && !contents.includes("'../")) return [];
      const app = APPS.find(({ dir }) => file.startsWith(`${dir}/`));
      if (!app) return [];
      const out: Violation[] = [];
      walk(parseTypescript(file, contents).program, (node) => {
        const source =
          node.type === "ImportDeclaration" ||
          node.type === "ExportNamedDeclaration" ||
          node.type === "ExportAllDeclaration" ||
          node.type === "ImportExpression"
            ? node.source
            : undefined;
        if (source?.type !== "Literal" || typeof source.value !== "string")
          return;
        if (!source.value.startsWith("../")) return;
        const target = normalize(join(dirname(file), source.value));
        if (!target.startsWith(`${app.dir}/`)) return;
        const line = lineOf(contents, source.start);
        out.push({
          file,
          line,
          snippet: contents.split("\n")[line - 1]?.trim() ?? "",
          message: `Import "${app.alias}${target.slice(app.dir.length + 1)}", not "${source.value}": app code is reached through its path alias.`
        });
      });
      return out;
    };
  }
});
