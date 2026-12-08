// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { setVariables } from "@carbon/config/environment";
import { Pool } from "pg";
import type { Environment } from "vitest/runtime";
import { localDatabaseUrl } from "./database-url";
import { type InngestReceiver, startInngestReceiver } from "./inngest-receiver";

declare global {
  /** The worker's connection: what the tests' `db` queries on. */
  var databaseConnection: Pool;
  /** The worker's Inngest, which keeps the events the code under test sends. */
  var inngestReceiver: InngestReceiver;
}

/**
 * The database tests' Vitest environment: the process the code under test runs
 * in, with the variables its file names (`@carbon/config/environment`).
 *
 * It holds one connection for the worker's whole life, so Postgres compiles
 * each trigger, foreign key and posting function for it once. The tests of a
 * worker run one after the other, and each uses companies of its own: nothing
 * is put back between them, and a test that changes the session (a temp table,
 * a setting) opens its own connection with `connect`.
 */
export default {
  name: "carbon-database",
  viteEnvironment: "ssr",
  async setup(global, options) {
    setVariables(options);
    const connection = new Pool({
      connectionString: localDatabaseUrl(),
      max: 1,
      idleTimeoutMillis: 0,
      application_name: "carbon tests"
    });
    global.databaseConnection = connection;
    const inngest = await startInngestReceiver();
    global.inngestReceiver = inngest;
    process.env.INNGEST_EVENT_API_BASE_URL = inngest.url;
    return {
      async teardown() {
        inngest.close();
        await connection.end();
      }
    };
  }
} satisfies Environment;
