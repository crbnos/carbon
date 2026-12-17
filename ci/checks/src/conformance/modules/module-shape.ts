// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type ModuleDir, type Violation } from "../../check";
import { loadModules, modulesDir } from "../../sources/modules";

// An ERP module has one service, models and server file and no barrel:
// everything is imported from the file that defines it. Nothing else sits at
// its top level: a loose file there is a second home for code that belongs in
// the module files or in the package that owns its domain. See
// `.claude/rules/module-files.md`.
export const moduleShape = defineCheck({
  id: "module-shape",
  description:
    "Each ERP module: one <name>.service.ts (or <name>.ee.service.ts), one <name>.models.ts, types.ts, ui/, at most one <name>.server.ts and one <name>.utils.ts, *.pdf.tsx and tests; no barrel and no other top-level .ts/.tsx file.",
  provenance: {
    deprecates:
      "scattered service/models files, module barrels (index.ts, index.server.ts), and server files besides <module>.server.ts",
    replacedBy:
      "one <module>.service.ts + one <module>.models.ts; <module>.server.ts for the service functions; imports from the defining file",
    guards: {
      rule: ".claude/rules/module-files.md",
      reason:
        "A loose top-level file in a module is a second place to look for its code, and grows into a parallel module nobody owns."
    }
  },
  reads: { modules: (root) => loadModules(modulesDir(root)) },
  rule() {
    /** Literal entries every module must contain. Edit this to grow the rule. */
    const requiredEntries = ["types.ts", "ui"];
    const barrels = ["index.ts", "index.server.ts"];
    const isTest = (entry: string) => /\.(test|spec)\.tsx?$/.test(entry);

    function moduleShapeViolations(module: ModuleDir): Violation[] {
      const violations: Violation[] = [];
      const add = (snippet: string, message: string) =>
        violations.push({ file: module.name, line: 0, snippet, message });

      for (const name of requiredEntries) {
        if (!module.entries.includes(name)) {
          add(`missing:${name}`, `Module "${module.name}" is missing ${name}.`);
        }
      }

      for (const kind of ["service", "models"]) {
        const canonical = `${module.name}.${kind}.ts`;
        // A `.ee` infix marks a file as commercial-licensed (see root LICENSE);
        // a module may keep its single service/models file under that name.
        const eeVariant = `${module.name}.ee.${kind}.ts`;
        const found = module.entries.filter((e) => e.endsWith(`.${kind}.ts`));
        if (!found.includes(canonical) && !found.includes(eeVariant)) {
          add(
            `missing:${canonical}`,
            `Module "${module.name}" must have ${canonical} (or ${eeVariant}).`
          );
        }
        for (const extra of found.filter(
          (e) => e !== canonical && e !== eeVariant
        )) {
          add(
            `extra-${kind}:${extra}`,
            `Extra ${kind} file "${extra}" — fold into ${canonical}.`
          );
        }
      }

      for (const barrel of barrels.filter((b) => module.entries.includes(b))) {
        add(
          `barrel:${barrel}`,
          `Module "${module.name}" has a barrel (${barrel}): import from the file that defines a thing, and let the router import ${module.name}.server.ts as a namespace.`
        );
      }

      const server = `${module.name}.server.ts`;
      const servers = [server, `${module.name}.ee.server.ts`];
      for (const extra of module.entries.filter(
        (e) =>
          /\.server\.tsx?$/.test(e) &&
          !servers.includes(e) &&
          !isTest(e) &&
          !barrels.includes(e)
      )) {
        add(
          `extra-server:${extra}`,
          `"${extra}": a module's only .server file is ${server}, and it holds service functions. Move its functions into ${module.name}.service.ts.`
        );
      }

      const allowed = new Set([
        ...["server", "service", "models"].flatMap((kind) => [
          `${module.name}.${kind}.ts`,
          `${module.name}.ee.${kind}.ts`
        ]),
        `${module.name}.utils.ts`,
        "types.ts"
      ]);
      // Reported above as an extra service, models or server file, or a barrel.
      const reported = (e: string) =>
        /\.(service|models)\.ts$|\.server\.tsx?$/.test(e) ||
        barrels.includes(e);
      // TypeScript applies `x.d.json.ts` (allowArbitraryExtensions) only to the
      // `x.json` beside it, so the pair cannot move into a module file.
      const isJsonDeclaration = (e: string) =>
        e.endsWith(".d.json.ts") &&
        module.entries.includes(e.replace(/\.d\.json\.ts$/, ".json"));
      for (const loose of module.entries.filter(
        (e) =>
          /\.tsx?$/.test(e) &&
          !allowed.has(e) &&
          !e.endsWith(".pdf.tsx") &&
          !isTest(e) &&
          !isJsonDeclaration(e) &&
          !reported(e)
      )) {
        add(
          `misplaced:${loose}`,
          `"${loose}" sits at the top of module "${module.name}", which holds only the module files, types.ts, *.pdf.tsx, tests and ui/. Move it: zod validators and their types to ${module.name}.models.ts (plain shared types to types.ts); a pure function a component calls to ${module.name}.utils.ts; a server-only building block to ${module.name}.service.ts; large or shared pure logic to the package that owns the domain, with its tests.`
        );
      }

      return violations;
    }

    return ({ modules }) => modules.flatMap(moduleShapeViolations);
  }
});
