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
 * For each new test, the declarations it uses from the modules its file
 * imports by relative path, and what those reach, are mutated in turn
 * (`mutants.ts`). One Vitest instance per package runs the tests with the
 * mutant served from memory (`engine.ts`): the working tree never changes. The
 * search and its verdict are `judgeTest` (`judge.ts`).
 *
 * `--budget` caps the run in seconds (240 by default, 45 with `--staged`):
 * a test the budget runs out on is not judged, and the run warns and passes. A
 * deliberate exception goes in `ci/checks/test-weight-allow.json` as
 * `"<test file> :: <test name>": "<why>"`.
 *
 * Out of scope: component tests (`.test.tsx`), the database and browser suites
 * under `tests/`, and code a test reaches only through an alias (`~/`, `#/`, a
 * package name). Exit 1 on a failing test, else 0.
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { repoRoot } from "../sources/migrations";
import { type Engine, openEngine } from "../test-weight/engine";
import { judgedAgainst, judgeTest, type Verdict } from "../test-weight/judge";
import {
  applyMutant,
  type Mutant,
  mutantsOf,
  reachable
} from "../test-weight/mutants";
import { bindings, packageOf, seedsOf } from "../test-weight/reach";
import {
  branchChanges,
  type Change,
  stagedChanges
} from "../test-weight/select";
import { matchesTemplate, namePattern } from "../test-weight/tests";

const ALLOW = new URL("../../test-weight-allow.json", import.meta.url);

type Args = {
  base: string;
  root: string;
  staged: boolean;
  budget: number;
  files: string[];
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

/** A mutant and the module it changes. */
type Target = { module: string; original: string; mutant: Mutant };

async function main(args: Args, engines: Map<string, Engine>): Promise<number> {
  const { root } = args;
  // lint-staged splits a long file list into parts run at once: the part that
  // names a test file judges it, and a part with none has nothing to do.
  if (args.staged && args.named && args.files.length === 0) return 0;
  const changes: Change[] | null = args.staged
    ? await stagedChanges(
        root,
        args.named
          ? new Set(args.files.map((f) => relative(root, resolve(f))))
          : null
      )
    : await branchChanges(root, args.base, (message) =>
        console.error(`test-weight: ${message}`)
      );
  if (!changes) {
    console.error(
      `test-weight: cannot resolve ${args.base}; fetch it first (git fetch origin main). Nothing checked.`
    );
    return 0;
  }
  const allow = existsSync(ALLOW)
    ? (JSON.parse(await readFile(ALLOW, "utf8")) as Record<string, string>)
    : {};
  const started = Date.now();
  const spent = () => (Date.now() - started) / 1000;
  const timeLeft = () => args.budget - spent();
  // A run gets what is left of the budget, at most 120 s.
  const deadline = () => Math.max(1000, Math.min(120_000, timeLeft() * 1000));
  const engineFor = (pkg: string) =>
    engines.get(pkg) ?? engines.set(pkg, openEngine(join(root, pkg))).get(pkg)!;
  const added = new Map(changes.map((change) => [change.file, change.added]));
  const earned = new Set<string>();
  let runs = 0;
  let failed = 0;

  const report = (file: string, name: string, verdict: Verdict) => {
    if (
      verdict === "earns" ||
      verdict === "untried" ||
      allow[`${file} :: ${name}`]
    )
      return;
    if (verdict === "undecided") {
      console.log(
        `::warning file=${file}::"${name}" was not judged: a run gave no answer before the time budget (${args.budget} s) or its own deadline.`
      );
      return;
    }
    const why =
      verdict === "kills-nothing"
        ? "it fails for none of the code changes the check tried in what it uses, so it checks nothing there"
        : "every mistake it catches, another test already catches";
    console.log(
      `::error file=${file}::"${name}" does not earn its place: ${why}. Delete it, or test a case the other tests miss. A deliberate exception goes in ci/checks/test-weight-allow.json.`
    );
    failed++;
  };

  for (const { file: testFile, source, added: fresh } of changes) {
    if (fresh.length === 0) continue;
    const pkg = await packageOf(root, testFile);
    const engine = engineFor(pkg);
    const imports = await bindings(root, testFile, source);
    const abs = (file: string) => join(root, file);
    const rel = (id: string) => {
      const [file, ...name] = id.split(" :: ");
      return `${relative(root, file as string)} :: ${name.join(" :: ")}`;
    };
    /** The tests reaching each module, and which pass as the code stands. */
    const baselines = new Map<
      string,
      { files: string[]; passing: string[] } | null
    >();
    const baselineOf = async (module: string) => {
      if (!baselines.has(module)) {
        const files = await engine.related(abs(module), deadline());
        const result =
          files && (await engine.run(files, null, null, deadline()));
        runs += 2;
        baselines.set(
          module,
          files && result
            ? {
                files,
                passing: [...result]
                  .filter(([, ok]) => ok)
                  .map(([id]) => rel(id))
              }
            : null
        );
      }
      return baselines.get(module) ?? null;
    };

    for (const test of fresh) {
      const mine = (id: string) => {
        const [file, ...name] = rel(id).split(" :: ");
        return (
          file === testFile &&
          matchesTemplate(test.name, name.join(" :: "), test.each)
        );
      };
      const seeds = seedsOf(testFile, source, test, imports);
      if (seeds.size === 0) continue; // it uses nothing this check can mutate
      if (timeLeft() <= 0) {
        report(testFile, test.name, "undecided");
        continue;
      }
      const pattern = namePattern(test.parts, test.each);
      // The test must run, and pass, on its own, or a failure says nothing.
      const own = await engine.run([abs(testFile)], pattern, null, deadline());
      runs++;
      const ownResults = own ? [...own].filter(([id]) => mine(id)) : [];
      if (ownResults.length === 0 || ownResults.some(([, ok]) => !ok)) {
        console.log(
          `::warning file=${testFile}::"${test.name}" was not judged: it does not run and pass on its own.`
        );
        continue;
      }

      const targets: Target[] = [];
      const others = new Map<string, Set<string>>();
      for (const [module, names] of seeds) {
        const baseline = await baselineOf(module);
        if (!baseline) continue;
        others.set(
          module,
          new Set(
            judgedAgainst(
              baseline.passing.filter((id) => !mine(id)),
              added,
              earned
            )
          )
        );
        const original = await readFile(abs(module), "utf8");
        for (const name of reachable(module, original, names))
          for (const mutant of mutantsOf(module, original, new Set([name])))
            targets.push({ module, original, mutant });
      }

      const verdict = await judgeTest(targets, {
        timeLeft,
        async alone({ module, original, mutant }) {
          runs++;
          const result = await engine.run(
            [abs(testFile)],
            pattern,
            { file: abs(module), text: applyMutant(original, mutant) },
            deadline()
          );
          if (!result) return null;
          return (
            result.size === 0 || [...result].some(([id, ok]) => mine(id) && !ok)
          );
        },
        async others({ module, original, mutant }, only) {
          runs++;
          const judged = others.get(module) ?? new Set<string>();
          const files = only
            ? [
                ...new Set(
                  [...only].map((id) => abs(id.split(" :: ")[0] as string))
                )
              ]
            : (baselines.get(module)?.files ?? []);
          const result = await engine.run(
            files,
            null,
            { file: abs(module), text: applyMutant(original, mutant) },
            deadline()
          );
          if (!result || result.size === 0) return null; // no report says nothing
          const byId = new Map([...result].map(([id, ok]) => [rel(id), ok]));
          return new Set(
            [...(only ?? judged)].filter((id) => byId.get(id) !== true)
          );
        }
      });
      if (verdict === "earns") earned.add(`${testFile} :: ${test.name}`);
      report(testFile, test.name, verdict);
    }
  }
  console.error(
    `test-weight: ${runs} vitest runs in ${Math.round(spent())} s (budget ${args.budget} s).`
  );
  if (failed > 0)
    console.error(`test-weight: ${failed} new test(s) catch nothing new.`);
  return failed > 0 ? 1 : 0;
}

const engines = new Map<string, Engine>();
const closeAll = () => {
  for (const engine of engines.values()) engine.close();
};
// The engines are child processes in their own groups: stop them with us.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => {
    closeAll();
    process.exit(130);
  });
process.on("exit", closeAll);

process.exitCode = await main(
  parseArgs(process.argv.slice(2)),
  engines
).finally(closeAll);
