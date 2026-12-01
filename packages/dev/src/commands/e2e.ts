// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync
} from "node:fs";
import { intro, log, outro } from "@clack/prompts";
import { execa } from "execa";
import { join } from "pathe";
import { loadEnvFiles } from "../env.js";
import { getWorktreeRoot } from "../git.js";
import { ensureDockerRunning } from "../services/compose.js";
import {
  applyMigrations,
  syncAuthz,
  waitForApi,
  waitForPostgres
} from "../services/migrations.js";
import { loadServiceSchemas, withAdmin } from "../services/service-schemas.js";
import { prepareTestDatabase } from "../services/test-database.js";
import { type DbTarget, dbUrl } from "../stack.js";
import { type JwtCreds, readDevJwt } from "../worktree.js";

// Away from every port crbn picks, so it runs beside the worktrees' stacks.
const PORTS = { PORT_API: 44321, PORT_DB: 44322, PORT_REDIS: 44379 };
const DB: DbTarget = { port: PORTS.PORT_DB, database: "postgres" };

const MARK =
  "# Written by `crbn e2e`: the database the e2e database tests run on.";

/** Whether an `.env.local` is one `crbn e2e` wrote, and not a stack's. */
export const isE2eEnv = (contents: string) => contents.startsWith(MARK);

/** What the tests, the type and swagger generators and the compose file read. */
export function e2eEnv(jwt: JwtCreds): string {
  const env = {
    ...PORTS,
    SUPABASE_DB_URL: dbUrl(DB),
    // The Supabase CLI asks this Postgres for TLS, which it does not serve.
    PGSSLMODE: "disable",
    SUPABASE_URL: `http://127.0.0.1:${PORTS.PORT_API}`,
    SUPABASE_ANON_KEY: jwt.anonKey,
    SUPABASE_SERVICE_ROLE_KEY: jwt.serviceKey,
    SUPABASE_JWT_SECRET: jwt.secret,
    REDIS_URL: `redis://127.0.0.1:${PORTS.PORT_REDIS}`
  };
  const lines = Object.entries(env).map(([name, value]) => `${name}=${value}`);
  return `${[MARK, ...lines].join("\n")}\n`;
}

/** Builds the empty, migrated database the e2e database tests run on, starts
 *  the API on it and leaves both running. Vitest runs the tests. `allTriggers`
 *  keeps the triggers no test reads. */
export async function e2e({ allTriggers = false } = {}) {
  intro("Carbon · e2e database");
  const root = await getWorktreeRoot();
  const envFile = join(root, ".env.local");
  if (existsSync(envFile) && !isE2eEnv(readFileSync(envFile, "utf8"))) {
    throw new Error(
      "this checkout has a stack of its own (.env.local), and its database tests run on that: run crbn e2e in a checkout without one"
    );
  }
  await ensureDockerRunning();
  const jwt = readDevJwt();
  writeFileSync(envFile, e2eEnv(jwt));
  loadEnvFiles(root);

  const compose = (...args: string[]) =>
    execa(
      "docker",
      [
        // The dev stack's file names variables these services do not use.
        "--log-level=error",
        "compose",
        "--progress=quiet",
        "--env-file",
        envFile,
        "-f",
        join(root, "packages/dev/docker/docker-compose.e2e.yml"),
        ...args
      ],
      { stdio: ["ignore", "ignore", "inherit"] }
    );

  await compose("down", "--volumes");
  await compose("up", "-d", "postgres", "redis");
  await waitForPostgres(DB);
  log.step("Postgres and Redis are up");

  await loadServiceSchemas(root, DB);
  await applyMigrations(root, DB);
  log.step("migrations applied");

  log.step(`RLS policies: ${await syncAuthz(root, DB)}`);

  const prepared = await withAdmin(DB, (c) =>
    prepareTestDatabase(c, { allTriggers })
  );
  log.step(prepared);

  // After the migrations, so PostgREST's first schema cache has them.
  await compose("up", "-d", "postgrest", "api-gw");
  await waitForApi(PORTS.PORT_API, jwt.serviceKey, { auth: false });

  if (process.env.GITHUB_ENV) {
    appendFileSync(process.env.GITHUB_ENV, `SUPABASE_DB_URL=${dbUrl(DB)}\n`);
  }
  outro(
    `the API answers on :${PORTS.PORT_API}; SUPABASE_DB_URL=${dbUrl(DB)} (stop it: docker compose -p crbn-e2e down)`
  );
}
