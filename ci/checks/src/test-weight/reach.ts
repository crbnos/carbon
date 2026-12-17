// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { access } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseTypescript } from "../sources/syntax";
import { identifiersIn } from "./mutants";
import type { TestDecl } from "./tests";

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false
  );

/** The module a relative import names, or null when it is not a TypeScript source. */
async function resolveModule(
  root: string,
  fromDir: string,
  spec: string
): Promise<string | null> {
  const base = join(fromDir, spec).replace(/\.(?:js|ts)$/, "");
  for (const candidate of [`${base}.ts`, join(base, "index.ts")])
    if (
      !candidate.endsWith(".test.ts") &&
      (await exists(join(root, candidate)))
    )
      return candidate;
  return null;
}

/**
 * What a test file imports by relative path: each local name, its module, and
 * its name there (null for a default or namespace import, which can reach
 * anything in the module). Type imports add no code to mutate.
 */
export async function bindings(root: string, testFile: string, source: string) {
  const out = new Map<string, { module: string; imported: string | null }>();
  for (const imp of parseTypescript(testFile, source).module.staticImports) {
    const spec = imp.moduleRequest.value;
    if (!spec.startsWith(".")) continue;
    const module = await resolveModule(root, dirname(testFile), spec);
    if (!module) continue;
    for (const entry of imp.entries) {
      if (entry.isType) continue;
      out.set(entry.localName.value, {
        module,
        imported:
          entry.importName.kind === "Name"
            ? (entry.importName.name ?? null)
            : null
      });
    }
  }
  return out;
}

/** Per module, the declarations `test`'s body uses from what its file imports. */
export function seedsOf(
  testFile: string,
  source: string,
  test: TestDecl,
  imports: Awaited<ReturnType<typeof bindings>>
): Map<string, Set<string>> {
  const used = identifiersIn(testFile, source, test.start, test.end);
  const seeds = new Map<string, Set<string>>();
  for (const [local, { module, imported }] of imports) {
    if (!used.has(local)) continue;
    const names = seeds.get(module) ?? new Set<string>();
    if (imported) names.add(imported);
    else for (const name of used) names.add(name);
    seeds.set(module, names);
  }
  return seeds;
}

/** The folder of the nearest package.json above `file`. */
export async function packageOf(root: string, file: string): Promise<string> {
  let dir = dirname(file);
  while (dir !== "." && !(await exists(join(root, dir, "package.json"))))
    dir = dirname(dir);
  return dir;
}
