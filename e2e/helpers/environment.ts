// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Pool } from "pg";
import type { Environment } from "vitest/runtime";
import { localDatabaseUrl } from "./database-url";

declare global {
  /** The worker's connection: what the tests' `db` queries on. */
  var databaseConnection: Pool;
}

/**
 * The database tests' Vitest environment: the process the code under test runs
 * in. It holds one connection for the worker's whole life, so Postgres compiles
 * each trigger, foreign key and posting function for it once. The tests of a
 * worker run one after the other, and each uses companies of its own: nothing
 * is put back between them, and a test that changes the session (a temp table,
 * a setting) opens its own connection with `connect`.
 *
 * A test file says which variables it needs, and they are set before any
 * module loads, so `@carbon/env` reads them:
 *
 *   // @vitest-environment-options {"CARBON_EDITION":"enterprise"}
 *
 * Vitest runs the files that say the same in the same workers, which share
 * loaded modules, and never in a worker with others.
 */
export default {
  name: "carbon",
  viteEnvironment: "ssr",
  setup(global, options: Record<string, Record<string, string>>) {
    // The file's own options come keyed by this environment's path.
    for (const variables of Object.values(options)) {
      Object.assign(process.env, variables);
    }
    const connection = new Pool({
      connectionString: localDatabaseUrl(),
      max: 1,
      idleTimeoutMillis: 0,
      application_name: "carbon tests"
    });
    global.databaseConnection = connection;
    return { teardown: () => connection.end() };
  }
} satisfies Environment;
