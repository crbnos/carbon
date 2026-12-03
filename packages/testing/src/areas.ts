// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import type { TestFilter } from "e2e";
import picomatch from "picomatch";

/**
 * Where a suite, the app's modules and its routes are, from the repository root. A
 * suite's tests are in `<suite>/<module>/*.e2e.ts`, its records in
 * `<suite>/records/<module>/*.ts`, and `<suite>/test.ts` imports every record
 * a test reaches as `carbon.<record>`.
 */
export interface Layout {
  suite: string;
  modules: string;
  /** Route files, each reaching the modules it imports. */
  routes: string;
}

/** Changed files that reach no browser test: notes, docs, other suites. */
const isUnreachable = picomatch(
  [
    ".ai/**",
    ".claude/**",
    "docs/**",
    "**/*.md",
    "tests/integration/**",
    "**/*.test.{ts,tsx}",
    ".github/**"
  ],
  { dot: true, ignore: ".github/workflows/browser-tests.yml" }
);

/** The folder after `prefix`: `sales` of `<prefix>/sales/…`. */
const folderAfter = (prefix: string, file: string) =>
  file.slice(prefix.length + 1).split("/")[0];

/** A test file's modules: its folder's, and those of every record it uses
 *  and every record those use, by their folders and their app imports. */
export function testAreas(
  layout: Layout,
  testFile: string,
  read: (path: string) => string
): Set<string> {
  const areas = new Set<string>();
  const own = testFile.slice(layout.suite.length + 1).split("/");
  if (own.length > 1 && own[0]) areas.add(own[0]);

  // `carbon.purchaseOrder` → `./records/purchasing/purchase-order.ts`.
  const recordFiles = new Map<string, string>();
  const index = read(join(layout.suite, "test.ts"));
  for (const [, names, path] of index.matchAll(
    /import\s*\{([^}]*)\}\s*from\s*"(\.\/records\/[^"]+)"/g
  )) {
    for (const name of (names ?? "").split(",")) {
      const record = name.replace(/\btype\b/, "").trim();
      if (record) recordFiles.set(record, join(layout.suite, path ?? ""));
    }
  }

  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const records = relative(join(layout.suite, "records"), file).split("/");
    if (records.length > 1 && records[0]) areas.add(records[0]);
    const source = read(file);
    for (const [, module] of source.matchAll(/from\s*"~\/modules\/([^/"]+)/g))
      if (module) areas.add(module);
    for (const [, path] of source.matchAll(/from\s*"(\.\.?\/[^"]+\.ts)"/g))
      if (path) visit(normalize(join(dirname(file), path)));
  };
  const test = read(testFile);
  for (const [, record] of test.matchAll(/\bcarbon\.(\w+)/g)) {
    // `carbon.approvedSupplier()` is a supplier, made once per worker.
    const name = record === "approvedSupplier" ? "supplier" : record;
    const file = recordFiles.get(name ?? "");
    if (file) visit(file);
  }
  return areas;
}

/** The modules a route imports, but the shared one; none when it is gone. */
function routeModules(file: string, read: (path: string) => string) {
  const modules = new Set<string>();
  let source: string;
  try {
    source = read(file);
  } catch {
    return modules;
  }
  for (const [, module] of source.matchAll(/from\s*"~\/modules\/([^/"]+)/g))
    if (module && module !== "shared") modules.add(module);
  return modules;
}

/** What a change reaches: modules and test files, or the first file in no
 *  one module, which reaches every test. */
export function changeAreas(
  layout: Layout,
  files: readonly string[],
  read: (path: string) => string
): { modules: Set<string>; testFiles: Set<string> } | { unmapped: string } {
  const modules = new Set<string>();
  const testFiles = new Set<string>();
  const records = `${layout.suite}/records`;
  const isModule = picomatch(`${layout.modules}/*/**`);
  const isRecord = picomatch(`${records}/*/**`);
  const isTestFile = picomatch(`${layout.suite}/*/*.e2e.ts`);
  const isRoute = picomatch(`${layout.routes}/**`);
  for (const file of files) {
    if (isUnreachable(file)) continue;
    const reached = isModule(file)
      ? folderAfter(layout.modules, file)
      : isRecord(file)
        ? folderAfter(records, file)
        : undefined;
    // Every module may use the shared one.
    if (reached && reached !== "shared") modules.add(reached);
    else if (isTestFile(file)) testFiles.add(file);
    else if (isRoute(file)) {
      const imported = routeModules(file, read);
      if (imported.size === 0) return { unmapped: file };
      for (const name of imported) modules.add(name);
    } else return { unmapped: file };
  }
  return { modules, testFiles };
}

/**
 * Runs the tests whose modules a change reaches, by the files it changed
 * (`--changed-since`). A route reaches the modules it imports. A change to
 * anything else that is not one module's, such as a package, a component or a
 * migration, runs every test: a filter that guesses wrong passes a broken flow.
 */
export function areasFilter(
  layout: Layout,
  read: (path: string) => string = (path) => readFileSync(path, "utf8")
) {
  return {
    name: "areas",
    filter(tests, { changes, projectRoot }) {
      const fromRepository = (path: string) => read(join(changes.root, path));
      const reached = changeAreas(layout, changes.files, fromRepository);
      if ("unmapped" in reached) {
        return {
          exclude: {},
          note: `${reached.unmapped} is in no one module, so every test runs`
        };
      }
      const fromRoot = relative(changes.root, projectRoot);
      const exclude: Record<string, string> = {};
      const relevance: Record<string, number> = {};
      const areasByFile = new Map<string, Set<string>>();
      for (const test of tests) {
        const file = join(fromRoot, test.file);
        if (file.endsWith(".setup.e2e.ts")) continue;
        if (reached.testFiles.has(file)) {
          relevance[test.id] = 1;
          continue;
        }
        let areas = areasByFile.get(file);
        if (!areas) {
          areas = testAreas(layout, file, fromRepository);
          areasByFile.set(file, areas);
        }
        if ([...areas].some((area) => reached.modules.has(area))) {
          relevance[test.id] = 1;
        } else {
          exclude[test.id] =
            `the change reaches none of its modules (${[...areas].join(", ")})`;
        }
      }
      const modules = [...reached.modules].join(", ") || "none";
      return { exclude, relevance, note: `modules changed: ${modules}` };
    }
  } satisfies TestFilter;
}
