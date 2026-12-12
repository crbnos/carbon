// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What Postgres decides alone: each .sql file here, run with psql. Each rolls
// its own transaction back. They use psql's own commands (\set, \echo), so
// psql runs them: the one in the stack's Postgres for SQL files
// (CARBON_TEST_SQL_POSTGRES, from `crbn test`), as the migrations' owner, as
// they alter what the migrations made, from the checkout's root (/repo), as
// some read repository files. A change to one of them reruns the suite
// (`filesEveryTestDependsOn` in the config), as nothing imports them.

import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import { promisify } from "node:util";
import { beforeAll, describe, expect, test } from "vitest";

const container = process.env.CARBON_TEST_SQL_POSTGRES;

const files = readdirSync(import.meta.dirname)
  .filter((file) => file.endsWith(".test.sql"))
  .toSorted();

/** Runs `file` with psql: null when it passed, else what psql printed. */
async function psql(file: string): Promise<string | null> {
  try {
    await promisify(execFile)(
      "docker",
      [
        "exec",
        "-w",
        "/repo",
        container ?? "",
        "psql",
        "-U",
        "supabase_admin",
        "-d",
        "postgres",
        "-X",
        "-q",
        "-v",
        "ON_ERROR_STOP=1",
        "-f",
        `tests/integration/sql/${file}`
      ],
      { maxBuffer: 16 * 1024 * 1024 }
    );
    return null;
  } catch (error) {
    const { stdout = "", stderr = "" } = error as {
      stdout?: string;
      stderr?: string;
    };
    return `${stdout}${stderr}`.trim() || `psql failed on ${file}`;
  }
}

/** Fails with the error psql stopped on first (`psql:<file>:<line>: ERROR:
 *  …`), not the CONTEXT lines after it. */
const passes = (output: string | null) => {
  const lines = output?.split("\n") ?? [];
  expect(
    output,
    lines.find((line) => line.includes("ERROR:")) ??
      lines.findLast((line) => line.trim() !== "")
  ).toBeNull();
};

// As their own statement_timeout.
const TIMEOUT = 120_000;

// Outside `crbn test` there is no Postgres for them, and they are skipped.
describe.skipIf(!container)("SQL", () => {
  // It makes what the tests read: it is no test.
  beforeAll(async () => passes(await psql("setup.sql")), TIMEOUT);

  test.each(files)("%s", async (file) => passes(await psql(file)), TIMEOUT);
});
