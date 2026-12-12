// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { diffBase, stagedParents } from "../sources/git";
import { newTestNames, type TestDecl, testsOf } from "./tests";

const run = promisify(execFile);
const git = async (root: string, args: string[]) =>
  (await run("git", args, { cwd: root, maxBuffer: 256 * 1024 * 1024 })).stdout;
const show = (root: string, ref: string, file: string) =>
  git(root, ["show", `${ref}:${file}`]).catch(() => "");

/** A unit test file under an app's `app/` or a package's `src/`. */
export const UNIT_TEST =
  /^(?:apps\/[^/]+\/app|packages\/[^/]+\/src)\/.+\.test\.ts$/;

/** A test file the change adds to, edits or moves, and the tests it adds. */
export type Change = { file: string; source: string; added: TestDecl[] };

/**
 * The tests in `status` (`git diff --name-status` lines) that are new: a
 * name no parent of the change declares, read at the old path for a moved
 * file.
 */
async function changes(
  status: string,
  before: (file: string) => Promise<string[]>,
  after: (file: string) => Promise<string>
): Promise<Change[]> {
  const out: Change[] = [];
  for (const line of status.split("\n").filter(Boolean)) {
    const [kind, from, to] = line.split("\t") as [string, string, string?];
    const file = kind.startsWith("R") && to ? to : from;
    if (!UNIT_TEST.test(file)) continue;
    const source = await after(file);
    const old = (await before(from)).flatMap((text) =>
      testsOf(file, text).map((t) => t.name)
    );
    const fresh = new Set(
      newTestNames(
        old,
        testsOf(file, source).map((t) => t.name)
      )
    );
    out.push({
      file,
      source,
      added: testsOf(file, source).filter((t) => fresh.has(t.name))
    });
  }
  return out;
}

/**
 * The tests staged for commit that are new against every parent the commit
 * will have (during a merge, what the merged branch brought is not new).
 * With `named`, only those test files.
 */
export async function stagedChanges(
  root: string,
  named: Set<string> | null
): Promise<Change[]> {
  const parents = stagedParents(root);
  const all = await changes(
    await git(root, ["diff", "--cached", "--name-status", "--diff-filter=AMR"]),
    (file) => Promise.all(parents.map((ref) => show(root, ref, file))),
    (file) => show(root, "", file)
  );
  return named ? all.filter((change) => named.has(change.file)) : all;
}

/** The tests `<base>...HEAD` adds, or null when the base cannot be resolved. */
export async function branchChanges(
  root: string,
  base: string,
  note: (message: string) => void
): Promise<Change[] | null> {
  const from = diffBase(root, base, note);
  if (!from) return null;
  return changes(
    await git(root, [
      "diff",
      "--name-status",
      "--diff-filter=AMR",
      from,
      "HEAD"
    ]),
    async (file) => [await show(root, from, file)],
    (file) => show(root, "HEAD", file)
  );
}
