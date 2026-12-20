// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pageById } from "@carbon/database/access";
import { defineCheck, type Violation } from "../../check";
import { parseTypescript, walk } from "../../sources/syntax";
import { lineOf } from "../../sources/text";
import { loadTypescriptFiles } from "../../sources/typescript";

/*
 * A gate is named through the one namespace, `Permissions.Sales.Quotes.Edit`,
 * never written as `{ "sales.quotes": "Edit" }`. Written by hand, the same
 * page and level was restated about 4,900 times in 1,600 files, and a level
 * above a page's `maxLevel` (a gate no grant can meet) type-checked. Several
 * pages, all held, are a spread of entries.
 *
 * It flags an object literal with a `"<page>": "<level>"` entry, in the
 * TypeScript of the apps and packages (tests are not read). The access
 * registry itself (`packages/database/src/access/`) builds the namespace and
 * is left out, and so is a generated file (`*.generated.ts`), which
 * serializes its gates as JSON.
 */
export const gateViaPermissions = defineCheck({
  id: "gate-via-permissions",
  description:
    'A gate names its page through Permissions (Permissions.Sales.Quotes.Edit), never as an inline { "sales.quotes": "Edit" } literal',
  provenance: {
    deprecates: 'inline gate literals ({ "sales.quotes": "Edit" })',
    replacedBy:
      "Permissions.<Module>.<Page>.<Level> from @carbon/database/access, spread for several pages",
    since: "2026-12-21",
    guards: {
      rule: ".claude/rules/conventions-services.md",
      reason:
        "a hand-written gate repeats a page and level the registry already names, and can ask for a level its page never grants"
    }
  },
  files: (root: string) =>
    loadTypescriptFiles(root, [
      "apps/erp/app",
      "apps/mes/app",
      "apps/academy/app",
      "apps/starter/app",
      ...readdirSync(join(root, "packages"))
        .map((name) => `packages/${name}/src`)
        .filter((dir) => existsSync(join(root, dir)))
    ]),
  rule() {
    const LEVELS = new Set(["View", "Create", "Edit", "Full"]);
    return (file, contents) => {
      if (
        file.startsWith("packages/database/src/access/") ||
        file.endsWith(".generated.ts")
      )
        return [];
      if (!/"(?:View|Create|Edit|Full)"/.test(contents)) return [];
      const out: Violation[] = [];
      walk(parseTypescript(file, contents).program, (node) => {
        if (node.type !== "ObjectExpression") return;
        const entry = node.properties.find(
          (property) =>
            property.type === "Property" &&
            !property.computed &&
            property.value.type === "Literal" &&
            typeof property.value.value === "string" &&
            LEVELS.has(property.value.value) &&
            pageById(
              property.key.type === "Identifier"
                ? property.key.name
                : property.key.type === "Literal"
                  ? String(property.key.value)
                  : ""
            ) !== undefined
        );
        if (!entry) return;
        const line = lineOf(contents, node.start);
        out.push({
          file,
          line,
          snippet: contents.split("\n")[line - 1]?.trim() ?? "",
          message:
            "A gate written as a literal: name it through Permissions (Permissions.Sales.Quotes.Edit from @carbon/database/access), and spread entries for several pages ({ ...Permissions.Sales.Returns.Edit, ...Permissions.Quality.Issues.Create })."
        });
      });
      return out;
    };
  }
});
