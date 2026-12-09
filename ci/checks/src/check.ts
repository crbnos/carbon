// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Bans, findBanned } from "./sources/matches";

/** A source file handed to a check: any text file, SQL or TypeScript. */
export type SourceFile = { file: string; contents: string };

/** One occurrence of a forbidden pattern. */
export type Violation = {
  /** Migration file basename, e.g. "20260101120000_foo.sql", or "<inline>" in unit tests. */
  file: string;
  /** 1-based line number; 0 if unknown. */
  line: number;
  /** The exact matched text. */
  snippet: string;
  /** Human-readable reason. */
  message: string;
};

/** Provenance: the transition event that retired the old pattern (spec §5.7). */
export type Provenance = {
  deprecates: string;
  replacedBy: string;
  /** Migration/commit that flipped the standard, if known. */
  since?: string;
  /**
   * The commit sha(s) of the past fix(es) the check encodes. The check's test
   * file names each sha in a case that replays the parent revision's code and
   * expects a finding, so the check is shown to catch the bug it exists for.
   * Enforced by `provenance.test.ts`.
   */
  incidents?: string[];
  /**
   * For a check that protects a rule before anyone has broken it, in place of
   * `incidents`: why breaking it costs, and the file that states the rule when
   * one does (the check is the rule's only statement otherwise). The check's
   * test file needs a case that names the check's id and expects a finding on
   * code shaped as the app would write it. Enforced by `provenance.test.ts`.
   */
  guards?: { rule?: string; reason: string };
};

/** A module folder and its top-level entry names. */
export type ModuleDir = { name: string; dir: string; entries: string[] };

/** Reads one input of the repository: every migration, the app's TypeScript, … */
export type Loader<T> = (root: string) => T;

/**
 * The repository a check reads. `read(load)` runs a loader once and keeps its
 * result, so checks that read the same input (every migration, the app's
 * TypeScript) share one read. A loader is any `(root) => T`; give one a name
 * at module level so every check that uses it passes the same function.
 */
export type Repo = {
  root: string;
  read<T>(load: Loader<T>): T;
};

/** PURE: the violations in one file. */
export type Scan = (file: string, contents: string) => Violation[];

type About = {
  id: string;
  description: string;
  /** The change that retired the old pattern; absent on a check that states an invariant. */
  provenance?: Provenance;
};

/**
 * One rule over the repository, made by `defineCheck`. `reads` lists the
 * loaders it declared, so the runner can group checks without running them;
 * `run` loads them through `repo.read` and applies the rule.
 */
export type Check = About & {
  reads: readonly Loader<unknown>[];
  run(repo: Repo): Violation[];
};

/** Every violation `scan` finds in `files`. */
export function eachFile(files: SourceFile[], scan: Scan): Violation[] {
  return files.flatMap(({ file, contents }) => scan(file, contents));
}

/** PURE: the violations in several loaded inputs. */
type Find<T> = (inputs: T) => Violation[];

type Loaders<T> = { [K in keyof T]: Loader<T[K]> };

/** A file rule that is data: what it bans in each file (`Bans`). */
type BansRule = About & { files: Loader<SourceFile[]> } & Bans;

/** A file rule with logic: `rule()` builds its `Scan`, and what that needs. */
type FileRule = About & { files: Loader<SourceFile[]>; rule(): Scan };

/** A rule over several inputs: `rule()` builds its `find`, and what that needs. */
type InputsRule<T> = About & { reads: Loaders<T>; rule(): Find<T> };

/**
 * A check, from the inputs it reads and its rule over them. A rule that only
 * bans patterns in some files names its `files` and gives the bans as data
 * (`banned`, `within`, `snippet`, `except`, `mayContain`). A rule with logic
 * gives `rule()`, which declares what the rule needs and returns it: a `Scan`
 * of one file for `files`, a `find` over the loaded inputs for `reads`.
 * `rule()` runs the first time the check does, so importing a check builds
 * nothing. No rule sees the repo, so a check reads only what it declares, and
 * a test calls `scan` or `find` with its own values.
 */
export function defineCheck(rule: BansRule): Check & { scan: Scan };
export function defineCheck(rule: FileRule): Check & { scan: Scan };
export function defineCheck<T extends Record<string, unknown>>(
  rule: InputsRule<T>
): Check & { find(inputs: T): Violation[] };
export function defineCheck(
  rule: BansRule | FileRule | InputsRule<Record<string, unknown>>
): Check & {
  scan?: Scan;
  find?(inputs: Record<string, unknown>): Violation[];
} {
  if ("reads" in rule) {
    const { reads, rule: build, ...about } = rule;
    return inputsCheck(about, reads, build);
  }
  if ("banned" in rule) {
    const { id, description, provenance, files, ...bans } = rule;
    return fileCheck(
      { id, description, provenance },
      files,
      () => (file, contents) => findBanned(file, contents, bans)
    );
  }
  const { files, rule: build, ...about } = rule;
  return fileCheck(about, files, build);
}

function fileCheck(
  about: About,
  files: Loader<SourceFile[]>,
  build: () => Scan
): Check & { scan: Scan } {
  const built = once(build);
  const scan: Scan = (file, contents) => built()(file, contents);
  return {
    ...about,
    scan,
    reads: [files],
    run: (repo) => eachFile(repo.read(files), scan)
  };
}

function inputsCheck(
  about: About,
  reads: Loaders<Record<string, unknown>>,
  build: () => Find<Record<string, unknown>>
): Check & { find: Find<Record<string, unknown>> } {
  const built = once(build);
  const find: Find<Record<string, unknown>> = (inputs) => built()(inputs);
  return {
    ...about,
    find,
    reads: Object.values(reads),
    run: (repo) =>
      find(
        Object.fromEntries(
          Object.entries(reads).map(([name, load]) => [name, repo.read(load)])
        )
      )
  };
}

/** What `build` returns, built on the first call and kept. */
function once<T>(build: () => T): () => T {
  let built: { value: T } | undefined;
  return () => {
    built ??= { value: build() };
    return built.value;
  };
}
