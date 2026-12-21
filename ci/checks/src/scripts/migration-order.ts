// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Fail when a branch adds a migration that does not come after its base's.
 *
 *   pnpm --filter @carbon/checks migration-order [base]
 *
 * `base` defaults to origin/main: fetch it first. CI passes the commit the pull
 * request is merged into.
 */

import { execFileSync } from "node:child_process";
import { findOutOfOrder } from "../migration-order";
import { repoRoot } from "../sources/migrations";

const MIGRATIONS = "packages/database/supabase/migrations/";

const migrationsAt = (ref: string) =>
  execFileSync("git", ["ls-tree", "--name-only", ref, MIGRATIONS], {
    cwd: repoRoot(),
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024
  })
    .split("\n")
    .filter((path) => path.endsWith(".sql"))
    .map((path) => path.slice(MIGRATIONS.length));

const base = process.argv.slice(2).find((arg) => arg !== "--") ?? "origin/main";
const found = findOutOfOrder(migrationsAt(base), migrationsAt("HEAD"));

for (const { file, after, reason } of found) {
  const problem =
    reason === "older"
      ? `is dated before ${after}, the newest migration it merges into`
      : `has the same time as ${after}`;
  console.error(
    `::error file=${MIGRATIONS}${file}::${file} ${problem}. Rename it to a later time (git mv), so a deploy and a new database apply it in the same order.`
  );
}
if (found.length > 0) process.exit(1);
console.log("Every migration this branch adds comes after its base's.");
