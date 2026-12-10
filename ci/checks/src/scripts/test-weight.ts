// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Fail a change whose new unit tests catch no mistake the other tests miss.
 *
 *   pnpm --filter @carbon/checks test-weight [base] [--root <repo>] [--budget <seconds>]
 *   pnpm --filter @carbon/checks test-weight --staged [files…]
 *
 * Judges the tests a change adds to a `*.test.ts` under an app's `app/` or a
 * package's `src/`: the diff `<base>...HEAD` (default `origin/main`), or with
 * `--staged` what is staged for commit (lint-staged runs it with the files).
 *
 * For each new test, the declarations its body uses from the modules its file
 * imports by relative path, and what those reach in the same module, are
 * mutated in that order (`mutantsOf`, `reachable`). Each mutant first runs the
 * new test alone; when that fails, it runs every test `vitest related` finds
 * for the module. The first mutant no other test catches proves the test
 * earns its place, and the search stops. A test fails when the search ends
 * with no such mutant: it caught nothing, or only what another test catches.
 *
 * `--budget` caps the run in seconds (240 by default, 45 with `--staged`):
 * a test the budget runs out on is not judged, and the run warns and passes. A deliberate exception goes in
 * `ci/checks/test-weight-allow.json` as `"<test file> :: <test name>": "<why>"`.
 *
 * Out of scope: component tests (`.test.tsx`), the database and browser
 * suites under `tests/`, and code a test reaches only through an alias
 * (`~/`, `#/`, a package name). Exit 1 on a failing test, else 0.
 */

import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  writeSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { diffBase, git, show, stagedParents } from "../sources/git";
import { repoRoot } from "../sources/migrations";
import { parseTypescript } from "../sources/syntax";
import {
  applyMutant,
  identifiersIn,
  judgedAgainst,
  matchesTemplate,
  mutantsOf,
  namePattern,
  newTestNames,
  reachable,
  testsOf
} from "../test-weight";

const ALLOW = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../test-weight-allow.json"
);
const UNIT_TEST = /^(?:apps\/[^/]+\/app|packages\/[^/]+\/src)\/.+\.test\.ts$/;

type Args = {
  base: string;
  root: string;
  staged: boolean;
  budget: number;
  /** The test files among the paths given (lint-staged passes every staged file). */
  files: string[];
  /** Whether any path was given: lint-staged gives each chunk its own files. */
  named: boolean;
};

function parseArgs(argv: string[]): Args {
  let base = "origin/main";
  let root = repoRoot();
  let staged = false;
  let budget: number | null = null;
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--root") root = resolve(argv[++i] ?? ".");
    else if (arg.startsWith("--root=")) root = resolve(arg.slice(7));
    else if (arg === "--staged") staged = true;
    else if (arg === "--budget") budget = Number(argv[++i]);
    else if (arg.startsWith("--budget=")) budget = Number(arg.slice(9));
    else if (arg !== "--") positional.push(arg);
  }
  // A path is a file, not the base: a base is a git ref.
  const isPath = (arg: string) =>
    existsSync(resolve(arg)) ||
    existsSync(join(root, arg)) ||
    /\.[cm]?[jt]sx?$/.test(arg);
  const paths = positional.filter(isPath);
  const refs = positional.filter((arg) => !isPath(arg));
  if (!staged && paths.length > 0) {
    console.error(
      `test-weight: ${paths[0]} is a file. The base is a git ref (default origin/main); --staged judges the staged tests.`
    );
    process.exit(2);
  }
  if (refs.length > 1) {
    console.error(`test-weight: one base ref, not ${refs.join(", ")}.`);
    process.exit(2);
  }
  return {
    base: refs[0] ?? base,
    root,
    staged,
    budget: budget ?? (staged ? 45 : 240),
    files: paths.filter((arg) => arg.endsWith(".test.ts")),
    named: paths.length > 0
  };
}

/**
 * What a test file imports by relative path from source modules: each local
 * name, its module, and the name it has there (`null` for a default or
 * namespace import, which can reach anything in the module).
 */
function bindings(
  root: string,
  testFile: string,
  source: string
): Map<string, { module: string; imported: string | null }> {
  const out = new Map<string, { module: string; imported: string | null }>();
  const { module } = parseTypescript(testFile, source);
  for (const imp of module.staticImports) {
    const spec = imp.moduleRequest.value;
    if (!spec.startsWith(".")) continue;
    const target = resolveModule(root, dirname(testFile), spec);
    if (!target) continue;
    for (const entry of imp.entries) {
      // Types are not code: a type import adds no declaration to mutate.
      if (entry.isType) continue;
      out.set(entry.localName.value, {
        module: target,
        imported:
          entry.importName.kind === "Name"
            ? (entry.importName.name ?? null)
            : null
      });
    }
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

/** A vitest run that a signal stopped: the whole check stops with it. */
class Stopped extends Error {}

/**
 * Runs vitest in `pkg` with `args` (a file list, or `related <module>`); the
 * full id of each test it ran, and whether it passed. Nothing passes when the
 * files fail to load. `timedOut` when it ran past `timeoutMs`.
 */
function vitest(
  root: string,
  pkg: string,
  args: string[],
  timeoutMs: number
): { tests: Map<string, boolean>; timedOut: boolean } {
  let timedOut = false;
  const out = join(tmpdir(), `test-weight-${process.pid}.json`);
  writeFileSync(out, "");
  try {
    execFileSync(
      "pnpm",
      [
        "exec",
        "vitest",
        ...args,
        "--run",
        "--reporter=json",
        `--outputFile=${out}`,
        "--testTimeout=5000"
      ],
      { cwd: join(root, pkg), stdio: "ignore", timeout: timeoutMs }
    );
  } catch (error) {
    // A failing test exits non-zero; the report still says which. A run past
    // its timeout is killed with ETIMEDOUT; any other signal is a Ctrl-C or a
    // kill aimed at this check, which stops too.
    const { code, signal, status } = error as NodeJS.ErrnoException & {
      signal?: string | null;
      status?: number | null;
    };
    if (code === "ETIMEDOUT") timedOut = true;
    // pnpm passes a Ctrl-C on as exit status 130 (SIGTERM: 143).
    else if (signal || status === 130 || status === 143)
      throw new Stopped(signal ?? String(status));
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
    // No report: nothing ran.
  }
  return { tests: result, timedOut };
}

/** The worktree's own git directory (each worktree mutates its own files). */
const gitDir = (root: string) =>
  git(root, ["rev-parse", "--absolute-git-dir"]).trim();

const sleep = (ms: number) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * One run at a time per worktree: two runs mutating one file would each
 * restore what the other wrote (lint-staged runs a long file list's chunks at
 * once). A lock whose run died is taken over. Returns its release.
 */
function lock(file: string): () => void {
  let told = false;
  for (;;) {
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return () => {
        if (
          existsSync(file) &&
          readFileSync(file, "utf8") === String(process.pid)
        )
          unlinkSync(file);
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const holder = Number(existsSync(file) ? readFileSync(file, "utf8") : 0);
    if (holder && !alive(holder)) {
      if (existsSync(file)) unlinkSync(file);
      continue;
    }
    if (!told) {
      console.error(`test-weight: waiting for run ${holder} in this worktree.`);
      told = true;
    }
    sleep(500);
  }
}

/**
 * The original of the file a run has mutated, kept in a journal beside the
 * lock until it is written back: a run killed mid-mutant (SIGKILL, a crash)
 * is undone by the exit handler or, failing that, by the next run.
 */
function mutations(root: string, journal: string) {
  const restore = () => {
    if (!existsSync(journal)) return 0;
    const saved = JSON.parse(readFileSync(journal, "utf8")) as Record<
      string,
      string
    >;
    for (const [file, text] of Object.entries(saved))
      writeFileSync(join(root, file), text);
    unlinkSync(journal);
    return Object.keys(saved).length;
  };
  return {
    restore,
    apply(module: string, original: string, text: string) {
      writeFileSync(journal, JSON.stringify({ [module]: original }));
      writeFileSync(join(root, module), text);
    }
  };
}

type Outcome = "earns" | "redundant" | "kills-nothing" | "undecided";

function main() {
  const args = parseArgs(process.argv.slice(2));
  const { root } = args;
  const allow = existsSync(ALLOW)
    ? (JSON.parse(readFileSync(ALLOW, "utf8")) as Record<string, string>)
    : {};

  // lint-staged splits a long file list and runs each part at once; the part
  // that names a test file judges it, and a part with none has nothing to do.
  if (args.staged && args.named && args.files.length === 0) return;

  // A run killed mid-mutant left its file mutated: write it back first.
  const release = lock(join(gitDir(root), "test-weight.lock"));
  const mutated = mutations(root, join(gitDir(root), "test-weight.journal"));
  process.on("exit", () => {
    mutated.restore();
    release();
  });
  const recovered = mutated.restore();
  if (recovered > 0)
    console.error(
      `test-weight: wrote back ${recovered} file(s) a stopped run left mutated.`
    );

  /** Changed test files from `git diff --name-status`; a renamed one keeps its old path. */
  const renamedFrom = new Map<string, string>();
  const testFiles = (status: string) =>
    status
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [kind, from, to] = line.split("\t") as [string, string, string?];
        if (kind.startsWith("R") && to) {
          renamedFrom.set(to, from);
          return to;
        }
        return from;
      })
      .filter((f) => UNIT_TEST.test(f));
  const oldPath = (f: string) => renamedFrom.get(f) ?? f;

  // The test files the change adds to, edits or moves, as they were and are.
  let changed: string[];
  let before: (file: string) => string[];
  let after: (file: string) => string;
  if (args.staged) {
    const named = new Set(args.files.map((f) => relative(root, resolve(f))));
    changed = testFiles(
      git(root, ["diff", "--cached", "--name-status", "--diff-filter=AMR"])
    ).filter((f) => !args.named || named.has(f));
    const parents = stagedParents(root);
    before = (f) => parents.map((ref) => show(root, ref, oldPath(f)) ?? "");
    after = (f) => show(root, "", f) ?? "";
  } else {
    const from = diffBase(root, args.base, (message) =>
      console.error(`test-weight: ${message}`)
    );
    if (!from) {
      console.error(
        `test-weight: cannot resolve ${args.base}; fetch it first (git fetch origin main). Nothing checked.`
      );
      return;
    }
    changed = testFiles(
      git(root, ["diff", "--name-status", "--diff-filter=AMR", from, "HEAD"])
    );
    before = (f) => [show(root, from, oldPath(f)) ?? ""];
    after = (f) => show(root, "HEAD", f) ?? "";
  }

  let runs = 0;
  let failed = 0;
  const started = Date.now();
  const spent = () => (Date.now() - started) / 1000;
  // A vitest run gets what is left of the budget, at most 120 s, at least 1 s.
  const timeLeft = () =>
    Math.max(1000, Math.min(120_000, (args.budget - spent()) * 1000));
  const report = (file: string, name: string, outcome: Outcome) => {
    if (outcome === "earns") return;
    if (allow[`${file} :: ${name}`]) return;
    if (outcome === "undecided") {
      console.log(
        `::warning file=${file}::"${name}" was not judged: the time budget (${args.budget} s) ran out first.`
      );
      return;
    }
    const why =
      outcome === "kills-nothing"
        ? "it fails for none of the code changes the check tried in what it uses, so it checks nothing there"
        : "every mistake it catches, another test already catches";
    console.log(
      `::error file=${file}::"${name}" does not earn its place: ${why}. Delete it, or test a case the other tests miss. A deliberate exception goes in ci/checks/test-weight-allow.json.`
    );
    failed++;
  };

  // Every test the change adds, by file; a new test is judged against the
  // tests already there and the new ones that earned their place before it.
  const addedByFile = new Map(
    changed.map((testFile) => {
      const now = testsOf(testFile, after(testFile));
      const names = new Set(
        newTestNames(
          before(testFile).flatMap((text) =>
            testsOf(testFile, text).map((t) => t.name)
          ),
          now.map((t) => t.name)
        )
      );
      return [testFile, now.filter((t) => names.has(t.name))] as const;
    })
  );
  const earned = new Set<string>();

  for (const testFile of changed) {
    const source = after(testFile);
    const added = new Set(addedByFile.get(testFile)?.map((t) => t.name));
    if (added.size === 0) continue;
    const pkg = packageOf(root, testFile);
    const imports = bindings(root, testFile, source);
    const related = new Map<
      string,
      { tests: Map<string, boolean>; timedOut: boolean }
    >();

    for (const test of testsOf(testFile, source)) {
      if (!added.has(test.name)) continue;
      const used = identifiersIn(testFile, source, test.start, test.end);
      // Per module: the declarations the test uses, then what they reach.
      const seeds = new Map<string, Set<string>>();
      for (const [local, { module, imported }] of imports) {
        if (!used.has(local)) continue;
        const set = seeds.get(module) ?? new Set<string>();
        if (imported) set.add(imported);
        else for (const name of used) set.add(name);
        seeds.set(module, set);
      }
      const mine = (id: string) => {
        const [file, ...rest] = id.split(" :: ");
        return (
          file === testFile &&
          matchesTemplate(test.name, rest.join(" :: "), test.each)
        );
      };
      if (seeds.size === 0) continue; // it uses nothing this check can mutate
      // The test must run, and pass, on its own, or a failure says nothing.
      if (spent() >= args.budget) {
        report(testFile, test.name, "undecided");
        continue;
      }
      const own = [
        ...vitest(
          root,
          pkg,
          [relative(pkg, testFile), "-t", namePattern(test.parts, test.each)],
          timeLeft()
        ).tests
      ].filter(([id]) => mine(id));
      runs++;
      if (own.length === 0 || own.some(([, ok]) => !ok)) {
        console.log(
          `::warning file=${testFile}::"${test.name}" was not judged: it does not run and pass on its own (vitest -t).`
        );
        continue;
      }

      let outcome: Outcome = "kills-nothing";
      let tried = false;
      // A run that timed out decided nothing: the mutant it skipped might
      // have been the one only this test catches.
      let skipped = false;
      search: for (const [module, names] of seeds) {
        const original = readFileSync(join(root, module), "utf8");
        const order = reachable(module, original, names);
        if (!related.has(module)) {
          related.set(
            module,
            vitest(root, pkg, ["related", relative(pkg, module)], timeLeft())
          );
          runs++;
        }
        const { tests: baseline, timedOut } = related.get(module) as {
          tests: Map<string, boolean>;
          timedOut: boolean;
        };
        // Without every related test, "no other test catches it" is unknown.
        if (timedOut) {
          outcome = "undecided";
          break;
        }
        const files = [
          ...new Set(
            [...baseline.keys()].map((id) => id.split(" :: ")[0] as string)
          )
        ];
        const others = judgedAgainst(
          [...baseline].filter(([id, ok]) => ok && !mine(id)).map(([id]) => id),
          addedByFile,
          earned
        );
        try {
          for (const name of order) {
            for (const mutant of mutantsOf(module, original, new Set([name]))) {
              if (spent() >= args.budget) {
                outcome = "undecided";
                break search;
              }
              tried = true;
              mutated.apply(module, original, applyMutant(original, mutant));
              const alone = vitest(
                root,
                pkg,
                [
                  relative(pkg, testFile),
                  "-t",
                  namePattern(test.parts, test.each)
                ],
                timeLeft()
              );
              runs++;
              // A mutant that hangs (or the budget ending) decides nothing.
              if (alone.timedOut) {
                skipped = true;
                continue;
              }
              const caught =
                alone.tests.size === 0 ||
                [...alone.tests].some(([id, ok]) => mine(id) && !ok);
              if (!caught) continue;
              if (outcome === "kills-nothing") outcome = "redundant";
              const all = vitest(
                root,
                pkg,
                files.map((f) => relative(pkg, f)),
                timeLeft()
              );
              runs++;
              // No report (a crashed run) says nothing about the other tests.
              if (all.timedOut || all.tests.size === 0) {
                skipped = true;
                continue;
              }
              let failing = others.filter((id) => all.tests.get(id) !== true);
              // Another test catches the mutant only if it fails again: a
              // flaky or slow test that failed once says nothing about it.
              if (failing.length > 0 && failing.length <= 20) {
                const again = vitest(
                  root,
                  pkg,
                  [
                    ...new Set(
                      failing.map((id) => id.split(" :: ")[0] as string)
                    )
                  ].map((f) => relative(pkg, f)),
                  timeLeft()
                );
                runs++;
                if (again.timedOut || again.tests.size === 0) {
                  skipped = true;
                  continue;
                }
                failing = failing.filter((id) => again.tests.get(id) !== true);
              }
              if (failing.length === 0) {
                outcome = "earns";
                break search;
              }
            }
          }
        } finally {
          mutated.restore();
        }
      }
      if (skipped && outcome !== "earns") outcome = "undecided";
      if (outcome === "earns") earned.add(`${testFile} :: ${test.name}`);
      if (!tried && outcome === "kills-nothing") continue; // nothing to mutate
      report(testFile, test.name, outcome);
    }
  }
  console.error(
    `test-weight: ${runs} vitest runs in ${Math.round(spent())} s (budget ${args.budget} s).`
  );
  if (failed > 0) {
    console.error(`test-weight: ${failed} new test(s) catch nothing new.`);
    process.exitCode = 1;
  }
}

// A Ctrl-C reaches vitest too, which stops and throws Stopped; this handler
// only keeps Node from dying before the mutated file is written back.
let signalled = false;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => {
    signalled = true;
  });
try {
  main();
} catch (error) {
  if (!(error instanceof Stopped)) throw error;
  signalled = true;
}
if (signalled) {
  console.error("test-weight: stopped; every mutated file is written back.");
  process.exit(130);
}
