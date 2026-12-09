// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Fail a change whose new unit tests catch no mistake the other tests miss.
 *
 *   pnpm --filter @carbon/checks test-weight [base] [--root <repo>]
 *
 * Diffs `<base>...HEAD` (default `origin/main`). For each `*.test.ts` under
 * an app's `app/` or a package's `src/` that the change adds or edits, the
 * tests it adds are judged. Their file's relative imports are the code under
 * test: each declaration they import is mutated (`mutantsOf`), and each
 * mutant runs against every test file in the package that imports the same
 * module. A new test fails when it kills no mutant (it checks nothing in the
 * code it imports) or when every mutant it kills, another test kills too.
 *
 * A deliberate exception goes in `ci/checks/test-weight-allow.json` as
 * `"<test file> :: <test name>": "<why>"`.
 *
 * Out of scope: component tests (`.test.tsx`), the database and browser
 * suites under `tests/`, and code a test reaches only through an alias
 * (`~/`, `#/`, a package name). Exit 1 on a failing test, else 0.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { globSync } from "tinyglobby";
import { diffBase, git, show } from "../sources/git";
import { repoRoot } from "../sources/migrations";
import { parseTypescript } from "../sources/syntax";
import {
  applyMutant,
  type Kills,
  matchesTemplate,
  type Mutant,
  mutantsOf,
  newTestNames,
  testNamesOf,
  verdicts
} from "../test-weight";

const ALLOW = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../test-weight-allow.json"
);
const UNIT_TEST = /^(?:apps\/[^/]+\/app|packages\/[^/]+\/src)\/.+\.test\.ts$/;

function parseArgs(argv: string[]): { base: string; root: string } {
  let base = "origin/main";
  let root = repoRoot();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--root") root = resolve(argv[++i] ?? ".");
    else if (arg.startsWith("--root=")) root = resolve(arg.slice(7));
    else if (arg !== "--") base = arg;
  }
  return { base, root };
}

/** The modules a test file imports by relative path, with the names it takes. */
function subjects(
  root: string,
  testFile: string,
  source: string
): Map<string, Set<string> | null> {
  const out = new Map<string, Set<string> | null>();
  const { module } = parseTypescript(testFile, source);
  for (const imp of module.staticImports) {
    const spec = imp.moduleRequest.value;
    if (!spec.startsWith(".")) continue;
    const target = resolveModule(root, dirname(testFile), spec);
    if (!target) continue;
    // Types are not code: a type import adds no declaration to mutate.
    const values = imp.entries.filter((e) => !e.isType);
    if (values.length === 0) continue;
    const names = values.some((e) => e.importName.kind !== "Name")
      ? null
      : new Set(values.map((e) => e.importName.name ?? ""));
    const seen = out.get(target);
    if (seen === null || names === null) out.set(target, null);
    else out.set(target, new Set([...(seen ?? []), ...names]));
  }
  return out;
}

function resolveModule(
  root: string,
  fromDir: string,
  spec: string
): string | null {
  const base = join(fromDir, spec).replace(/\.(?:js|ts)$/, "");
  for (const candidate of [`${base}.ts`, join(base, "index.ts")]) {
    if (existsSync(join(root, candidate)) && !candidate.endsWith(".test.ts")) {
      return candidate;
    }
  }
  return null;
}

function packageOf(root: string, file: string): string {
  let dir = dirname(file);
  while (dir !== "." && !existsSync(join(root, dir, "package.json"))) {
    dir = dirname(dir);
  }
  return dir;
}

function testFilesIn(root: string, dir: string): string[] {
  return globSync("**/*.test.ts", {
    cwd: join(root, dir),
    ignore: ["**/node_modules/**"]
  }).map((f) => join(dir, f));
}

/** Runs vitest on `files` in `pkg`; the full test id of each test, and whether it passed. */
function runTests(
  root: string,
  pkg: string,
  files: string[]
): Map<string, boolean> {
  const out = join(tmpdir(), `test-weight-${process.pid}.json`);
  try {
    execFileSync(
      "pnpm",
      [
        "exec",
        "vitest",
        "run",
        ...files.map((f) => relative(pkg, f)),
        "--reporter=json",
        `--outputFile=${out}`
      ],
      { cwd: join(root, pkg), stdio: "ignore", timeout: 180_000 }
    );
  } catch {
    // A failing test exits non-zero; the report still says which.
  }
  const result = new Map<string, boolean>();
  try {
    const report = JSON.parse(readFileSync(out, "utf8")) as {
      testResults: {
        name: string;
        assertionResults: { fullName: string; status: string }[];
      }[];
    };
    for (const file of report.testResults) {
      for (const a of file.assertionResults) {
        result.set(
          `${relative(root, file.name)} :: ${a.fullName}`,
          a.status === "passed"
        );
      }
    }
  } catch {
    // No report: the files failed to load, so nothing passed.
  }
  return result;
}

function main() {
  const { base, root } = parseArgs(process.argv.slice(2));
  const from = diffBase(root, base, (message) =>
    console.error(`test-weight: ${message}`)
  );
  if (!from) {
    console.error(
      `test-weight: cannot resolve ${base}; fetch it first (git fetch origin main). Nothing checked.`
    );
    return;
  }
  const allow = existsSync(ALLOW)
    ? (JSON.parse(readFileSync(ALLOW, "utf8")) as Record<string, string>)
    : {};

  const changed = git(root, [
    "diff",
    "--name-only",
    "--diff-filter=AM",
    from,
    "HEAD"
  ])
    .split("\n")
    .filter((f) => UNIT_TEST.test(f));

  let failed = 0;
  for (const testFile of changed) {
    const head = show(root, "HEAD", testFile) ?? "";
    const added = newTestNames(
      testNamesOf(testFile, show(root, from, testFile) ?? ""),
      testNamesOf(testFile, head)
    );
    if (added.length === 0) continue;

    const pkg = packageOf(root, testFile);
    const kills: Kills = new Map();
    let mutantCount = 0;
    for (const [module, names] of subjects(root, testFile, head)) {
      const original = readFileSync(join(root, module), "utf8");
      const mutants: Mutant[] = mutantsOf(module, original, names);
      if (mutants.length === 0) continue;
      const files = testFilesIn(root, pkg).filter((f) =>
        subjects(root, f, readFileSync(join(root, f), "utf8")).has(module)
      );
      const baseline = runTests(root, pkg, files);
      const passing = [...baseline].filter(([, ok]) => ok).map(([id]) => id);
      for (const id of passing) if (!kills.has(id)) kills.set(id, new Set());
      try {
        for (const mutant of mutants) {
          writeFileSync(join(root, module), applyMutant(original, mutant));
          const run = runTests(root, pkg, files);
          for (const id of passing) {
            if (run.get(id) !== true) kills.get(id)?.add(mutant.id);
          }
        }
      } finally {
        writeFileSync(join(root, module), original);
      }
      mutantCount += mutants.length;
      console.error(
        `test-weight: ${testFile}: ${mutants.length} mutants of ${module} against ${files.length} test files`
      );
    }
    if (mutantCount === 0) continue;

    // An it.each test is judged by its cases: it fails only if every case does.
    const ids = [...kills.keys()].filter((id) =>
      id.startsWith(`${testFile} :: `)
    );
    const failing = new Map(
      verdicts(
        ids.filter((id) =>
          added.some((t) => matchesTemplate(t, id.slice(testFile.length + 4)))
        ),
        kills
      ).map((v) => [v.test, v])
    );
    for (const template of added) {
      const cases = ids.filter((id) =>
        matchesTemplate(template, id.slice(testFile.length + 4))
      );
      if (cases.length === 0 || !cases.every((id) => failing.has(id))) continue;
      const key = `${testFile} :: ${template}`;
      if (allow[key]) continue;
      const v = failing.get(cases[0] as string);
      const why =
        v?.reason === "kills-nothing"
          ? "it fails for none of the code changes the check tried in what this file imports, so it checks nothing there"
          : `every mistake it catches (${v?.kills} mutants), another test already catches`;
      console.log(
        `::error file=${testFile}::"${template}" does not earn its place: ${why}. Delete it, or test a case the other tests miss. A deliberate exception goes in ci/checks/test-weight-allow.json.`
      );
      failed++;
    }
  }
  if (failed > 0) {
    console.error(`test-weight: ${failed} new test(s) catch nothing new.`);
    process.exitCode = 1;
  }
}

main();
