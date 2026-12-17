// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Warn when a branch changes race-protected code (`guarded-code.json`).
 *
 *   pnpm --filter @carbon/checks guarded-code [base] [--root <repo>]
 *
 * Diffs `<base>...HEAD` (default `origin/main`) in the repo at `--root`
 * (default: this checkout), and prints one GitHub Actions `::warning` per
 * guarded function the diff touches. Always exits 0: it tells the author
 * which database tests to keep passing, it does not block the change.
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  annotation,
  parseDiff,
  parseRegistry,
  touchedGuards
} from "../guarded-code";
import { diffBase, git, show } from "../sources/git";
import { repoRoot } from "../sources/migrations";

const REGISTRY = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../guarded-code.json"
);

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

function main() {
  const { base, root } = parseArgs(process.argv.slice(2));
  const registry = parseRegistry(readFileSync(REGISTRY, "utf8"));
  const files = [...new Set(registry.map((e) => e.file))];

  const from = diffBase(root, base, (message) =>
    console.error(`guarded-code: ${message}`)
  );
  if (!from) {
    console.error(
      `guarded-code: cannot resolve ${base}; fetch it first (git fetch origin main). Nothing checked.`
    );
    return;
  }

  const diff = parseDiff(
    // A developer's own diff tool (`diff.external`) prints no hunks to parse.
    git(root, [
      "diff",
      "-U0",
      "--no-color",
      "--no-ext-diff",
      from,
      "HEAD",
      "--",
      ...files
    ])
  );
  // Several entries share a file, and these files run to 30 000 lines.
  const sources = new Map<string, [string | null, string | null]>();
  const sourcesOf = (file: string) => {
    let pair = sources.get(file);
    if (!pair) {
      pair = [show(root, "HEAD", file), show(root, from, file)];
      sources.set(file, pair);
    }
    return pair;
  };
  for (const entry of registry) {
    const hunks = diff.get(entry.file);
    if (!hunks || hunks.length === 0) continue;
    const [newSource, oldSource] = sourcesOf(entry.file);
    const touches = touchedGuards(entry, hunks, newSource, oldSource);
    for (const touch of touches) console.log(annotation(touch));
  }
}

try {
  main();
} catch (error) {
  // A warning tool never fails the job; say why it checked nothing.
  console.error(
    `guarded-code: ${error instanceof Error ? error.message : String(error)}`
  );
}
