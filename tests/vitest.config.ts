// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { getWorkerConcurrency } from "@carbon/config/machine";
import {
  datasetAssets,
  linguiWithoutIdQuery,
  moduleMacrosOnly
} from "@carbon/dev/vite";
import { lingui } from "@lingui/vite-plugin";
import { configDefaults, defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

// A database test does real work against Postgres and PostgREST, and on a CI
// runner a test that takes 2 seconds alone has taken more than 5. Vitest's
// default 5 seconds failed a different one of them on one run in five.
const DATABASE_TIMEOUT = 60_000;
// Each worker loads the app's modules (0.7 GB) and takes its own connections,
// and keeps about one of Docker's cores busy in the database. Past that they
// get in each other's way: with Docker at 8 cores (14-core host), 5 workers
// ran the files in 53 s, 8 in 44 s, 11 in 95 s. A busy machine gets fewer.
const DATABASE_WORKERS = getWorkerConcurrency("integration", {
  cores: 1,
  memoryGB: 0.7,
  dockerCores: 1,
  max: 8
});
// Supabase's hook on creating or dropping a trigger or policy locks storage.buckets and
// realtime.messages to the end of the transaction, so a test that does
// deadlocks with every other test's company and broadcast. They run after the
// rest, one at a time.
const ALONE = [
  "integration/inventory/receipt-serial-entry.test.ts",
  // Two cases watch scrapRequest with a trigger of their own.
  "integration/inventory/scrap-approval.test.ts",
  "integration/platform/authz-helpers.test.ts",
  "integration/platform/authz-sync.test.ts",
  "integration/platform/event-attachments.test.ts"
];
// These call the local API as a user or API key. Every other file keeps
// the stubs below, so a route's own client reaches nothing.
const AS_A_USER = [
  "integration/invoicing/invoice-write-inputs.test.ts",
  "integration/production/batch-refill.test.ts",
  "integration/items/change-notice-new-item-as-user.test.ts",
  "integration/mes/console-toggle.test.ts",
  "integration/platform/console-operator-client.test.ts",
  "integration/users/role-override-counts.ee.test.ts",
  "integration/users/attribute-value-as-user.test.ts"
];
const readEnvLocalFile = (): Record<string, string | undefined> => {
  const file = ["../apps/erp/.env.local", "../.env.local"]
    .map((path) => resolve(import.meta.dirname, path))
    .find(existsSync);
  return file ? parseEnv(readFileSync(file, "utf8")) : {};
};
// The .sql files, run with psql in a Postgres of their own, so their locks
// hold up none of the tests beside them: one file, its files one at a time.
const SQL_FILES = "integration/sql/sql.test.ts";
// The auth package's clients and the posting gate read the API's URL and key
// from `@carbon/env`, so the database tests get the local stack's, and its Redis,
// which CI boots too. Without a stack the stubs below stand.
// A run of `crbn test` sets the stack's settings in this process; they win
// over the checkout's `.env.local`. The workers get them whole as
// CARBON_TEST_STACK_ENV (`localEnv` in helpers/supabase.ts), because the stubs
// below take the same names in a worker.
const STACK_ENV = [
  "PORT_API",
  "REDIS_URL",
  "SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_JWT_SECRET",
  "SUPABASE_DB_URL"
];
// The STACK_ENV settings that are set, from this process or else `.env.local`.
const localStackEnv = (): Record<string, string | undefined> => {
  const fromFile = readEnvLocalFile();
  return Object.fromEntries(
    STACK_ENV.flatMap((name) => {
      const value = process.env[name] || fromFile[name];
      return value ? [[name, value]] : [];
    })
  );
};
const stack = localStackEnv();
const databaseEnv = ((): Record<string, string> => {
  const { PORT_API, REDIS_URL, SUPABASE_SERVICE_ROLE_KEY } = stack;
  if (!PORT_API || !SUPABASE_SERVICE_ROLE_KEY) return {};
  const url = `http://127.0.0.1:${PORT_API}`;
  return {
    SUPABASE_URL: url,
    SUPABASE_INTERNAL_URL: url,
    SUPABASE_SERVICE_ROLE_KEY,
    ...(REDIS_URL ? { REDIS_URL } : {}),
    CARBON_TEST_STACK_ENV: JSON.stringify(stack)
  };
})();
const asAUserEnv = ((): Record<string, string> => {
  const { SUPABASE_ANON_KEY, SUPABASE_JWT_SECRET } = stack;
  return SUPABASE_ANON_KEY && SUPABASE_JWT_SECRET
    ? { SUPABASE_ANON_KEY, SUPABASE_JWT_SECRET }
    : {};
})();
// What every project shares: a file's own environment (`helpers/environment.ts`),
// and loaded modules. Loading the app's modules afresh for each file was nearly
// all of the suite's time: the tests ran in 24 of its 400 seconds on CI.
const database = {
  environment: "./helpers/environment.ts",
  isolate: false,
  testTimeout: DATABASE_TIMEOUT,
  hookTimeout: DATABASE_TIMEOUT,
  // @carbon/env throws at import time when these are unset; tests that
  // transitively import a module barrel (e.g. modules/shared) hit it.
  // Stub values that satisfy "is set" without enabling any side-effects.
  env: {
    INNGEST_SIGNING_KEY: "test",
    INNGEST_EVENT_KEY: "test",
    // Nothing listens there, so a request a test did not stub fails on every
    // machine, whatever runs on the developer's port 80.
    SUPABASE_URL: "http://127.0.0.1:9",
    SUPABASE_ANON_KEY: "test",
    SUPABASE_SERVICE_ROLE_KEY: "test",
    SUPABASE_API_URL: "http://127.0.0.1:9",
    SESSION_SECRET: "test",
    REDIS_URL: "redis://stub.invalid",
    ...databaseEnv
  }
};

// `--changed` (CI's Integration tests on a pull request) runs only the test
// files that import a changed file. A database test's result also depends on
// files it never imports; a change to one of these runs every test file.
// Vitest matches these globs against absolute paths.
const repo = resolve(import.meta.dirname, "..");
const filesEveryTestDependsOn = [
  // The schema the tests run against: migrations, RLS, RPCs, seed data and
  // the generated types.
  "packages/database/**",
  // The SQL test files, which integration/sql/sql.test.ts runs with psql
  // and does not import.
  "tests/integration/sql/**",
  // crbn, which builds and starts that database, and this config's Vite plugin.
  "packages/dev/**",
  // The tsconfig bases the packages extend (`**/tsconfig*.json` below).
  "packages/config/**",
  // Which versions of the dependencies install, and how.
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "patches/**",
  // The Node that runs the tests, in CI.
  ".nvmrc",
  // How the Lingui plugin compiles the messages of the modules under test.
  "lingui.config.js",
  // How CI builds the database and runs the tests.
  ".github/workflows/integration-tests.yml"
];

/**
 * Vitest's own order, with the files of one environment next to each other. A
 * worker whose next file wants another environment ends, and the one that
 * replaces it loads the app again: 53 workers in a run instead of 17.
 * The SQL files go first: one worker runs them for about 13 s, and started
 * last (Vitest goes by file size without past times) they ended the run.
 */
class ByEnvironment extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const environment = ({ moduleId }: TestSpecification) =>
      /@vitest-environment-options (.*)/.exec(
        readFileSync(moduleId, "utf8")
      )?.[1] ?? "";
    const sorted = await super.sort(files);
    const sqlFirst = sorted.toSorted(
      (a, b) =>
        Number(b.moduleId.endsWith(SQL_FILES)) -
        Number(a.moduleId.endsWith(SQL_FILES))
    );
    return [...Map.groupBy(sqlFirst, environment).values()].flat();
  }
}

// How the app under test is compiled.
const app = {
  // Compile Lingui macros in .ts modules as the app does, so a service that
  // reads a `msg` table can be imported without stubbing the macro. Components
  // (.tsx) keep their tests' own `@lingui/react/macro` mocks: compiled, the
  // hooks would need an I18nProvider no component test renders.
  plugins: [
    datasetAssets(),
    moduleMacrosOnly(linguiWithoutIdQuery(lingui({ macroTransform: true })))
  ],
  resolve: {
    tsconfigPaths: true
  }
};

export default defineConfig({
  test: {
    sequence: { sequencer: ByEnvironment },
    projects: [
      {
        ...app,
        test: {
          name: "parallel",
          include: ["integration/**/*.test.ts"],
          exclude: [...configDefaults.exclude, ...ALONE, ...AS_A_USER],
          ...database,
          setupFiles: ["./helpers/vitest-setup.ts"],
          maxWorkers: DATABASE_WORKERS,
          sequence: { groupOrder: 1 }
        }
      },
      {
        ...app,
        test: {
          name: "parallel as a user",
          include: AS_A_USER,
          ...database,
          setupFiles: ["./helpers/vitest-setup.ts"],
          env: { ...database.env, ...asAUserEnv },
          maxWorkers: DATABASE_WORKERS,
          sequence: { groupOrder: 1 }
        }
      },
      {
        ...app,
        test: {
          name: "sequential",
          include: ALONE,
          ...database,
          setupFiles: ["./helpers/vitest-setup.ts"],
          maxWorkers: 1,
          sequence: { groupOrder: 2 }
        }
      }
    ],
    forceRerunTriggers: [
      // Every package.json, and this config.
      ...configDefaults.forceRerunTriggers,
      // Where `~/` and each package's imports resolve, and how they compile.
      "**/tsconfig*.json",
      ...filesEveryTestDependsOn.map((path) => `${repo}/${path}`)
    ],
    passWithNoTests: true,
    // A passing test's logs are its failure paths working: shown only when it
    // fails. Set on the root: `crbn test` names its reporters, and then Vitest
    // ignores a project's `silent`.
    silent: "passed-only",
    // Once for the run; a project that extended this config would run it again.
    globalSetup: ["./helpers/setup.ts"]
  }
});
