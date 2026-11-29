// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { linguiWithoutIdQuery } from "@carbon/dev/vite";
import { lingui } from "@lingui/vite-plugin";
import { existsSync, globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import type { Plugin } from "vite";
import { configDefaults, defineConfig } from "vitest/config";

function moduleMacrosOnly(plugins: Plugin[]): Plugin[] {
  return plugins.map((plugin) => {
    const transform = plugin.transform;
    if (!transform) return plugin;
    const handler = typeof transform === "function" ? transform : transform.handler;
    const skippingComponents: typeof handler = function (code, id, options) {
      if (/\.tsx(\?|$)/.test(id)) return null;
      return handler.call(this, code, id, options);
    };
    // Keep the plugin's own hook filter: without it the transform runs on
    // every file, JSON and compiled classes included.
    return {
      ...plugin,
      transform:
        typeof transform === "function"
          ? skippingComponents
          : { ...transform, handler: skippingComponents }
    };
  });
}

const tests = globSync(["app/**/*.test.{ts,tsx}", "test/**/*.test.ts"], {
  cwd: import.meta.dirname
});
// Mocking a module, stubbing a global or writing process.env changes what
// every later import sees; a file that does gets modules of its own.
const isolates = (file: string) =>
  /\bvi\.(mock|doMock|stubGlobal|stubEnv)\(|process\.env(\.\w+|\[[^\]]+\])\s*=(?!=)|delete process\.env/.test(
    readFileSync(`${import.meta.dirname}/${file}`, "utf8")
  );
const isolated = tests.filter(isolates);
const shared = tests.filter((file) => !isolates(file));

// A database test does real work against Postgres and PostgREST, and on a CI
// runner a test that takes 2 seconds alone has taken more than 5. Vitest's
// default 5 seconds failed a different one of them on one run in five. They
// get the minute that `databaseTest` (test/database/fixtures/local-database.ts)
// already gives the tests written with it.
const DATABASE_TEST_TIMEOUT = 60_000;
// Each worker loads the app's modules and takes its own connections. Past three
// they get in each other's way: on 14 cores, 13 took 79 seconds, 3 took 49.
const DATABASE_WORKERS = 3;
// Vitest runs projects with different worker limits in separate groups.
const DATABASE_GROUP = { groupOrder: 1 };
// Supabase's hook on creating or dropping a trigger or policy locks storage.buckets and
// realtime.messages to the end of the transaction, so a test that does
// deadlocks with every other test's company and broadcast. They run after the
// rest, one at a time.
const ALONE = [
  "test/database/authz-sync.test.ts",
  "test/database/event-attachments.test.ts",
  // Its audit rows: a company's first audit write creates its table, and an
  // entry whose DDL deadlocks is skipped.
  "test/database/user-operations.test.ts"
];
// The auth package's clients and the posting gate read the API's URL and key
// from `@carbon/env`, so the database tests get the local stack's, and its Redis,
// which CI boots too. Without a stack the stubs below stand.
const localStackEnv = (): Record<string, string> => {
  const file = [".env.local", "../../.env.local"]
    .map((path) => resolve(import.meta.dirname, path))
    .find(existsSync);
  if (!file) return {};
  const { PORT_API, REDIS_URL, SUPABASE_SERVICE_ROLE_KEY } = parseEnv(
    readFileSync(file, "utf8")
  );
  if (!PORT_API || !SUPABASE_SERVICE_ROLE_KEY) return {};
  const url = `http://localhost:${PORT_API}`;
  return {
    SUPABASE_URL: url,
    SUPABASE_INTERNAL_URL: url,
    SUPABASE_SERVICE_ROLE_KEY,
    ...(REDIS_URL ? { REDIS_URL } : {})
  };
};
const databaseEnv = localStackEnv();
const usesDatabase = (file: string) => file.startsWith("test/database/");
const withoutDatabase = (files: string[]) =>
  files.filter((file) => !usesDatabase(file));
// Most database tests build their own company, so the tests of one file can
// run at the same time: they spend most of their time waiting on Postgres. A
// file whose tests share something (a hook's fixture, a module-level `let`, a
// spy or fake clock) runs its tests in order, and so does one that uses
// `expect.poll` or `expect.soft`, which look up the one running test.
const sharesStateAcrossTests = (file: string) =>
  /\b(beforeAll|beforeEach|afterAll|afterEach)\(|^let |\bvi\.(spyOn|useFakeTimers|setSystemTime)\(|\.mock(Implementation|ReturnValue|ResolvedValue|RejectedValue)|\.(poll|soft)\(/m.test(
    readFileSync(`${import.meta.dirname}/${file}`, "utf8")
  );

// Commercial features are off in the community edition, which an unset
// CARBON_EDITION reads as when `@carbon/env` loads. A file that tests one says
// `// @edition enterprise`, and those files share modules loaded with it set.
const isEnterprise = (file: string) =>
  /^\/\/ @edition enterprise\b/m.test(
    readFileSync(`${import.meta.dirname}/${file}`, "utf8")
  );
const databaseShared = shared.filter(
  (file) => usesDatabase(file) && !ALONE.includes(file)
);
const databaseCommunity = databaseShared.filter((file) => !isEnterprise(file));

// `--changed` (CI's Database tests on a pull request) runs only the test
// files that import a changed file. A database test's result also depends on
// files it never imports; a change to one of these runs every test file.
// Vitest matches these globs against absolute paths.
const repo = resolve(import.meta.dirname, "../..");
const filesEveryTestDependsOn = [
  // The schema the tests run against: migrations, RLS, RPCs, seed data and
  // the generated types.
  "packages/database/**",
  // crbn, which builds and starts that database, and this config's Vite plugin.
  "packages/dev/**",
  // The tsconfig bases the packages extend (`**/tsconfig*.json` below).
  "packages/config/**",
  // Which versions of the dependencies install, and how.
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".npmrc",
  "patches/**",
  // The Node that runs the tests, in CI.
  ".nvmrc",
  // How the Lingui plugin compiles the messages of the modules under test.
  "lingui.config.js",
  // How CI builds the database and runs the tests.
  ".github/workflows/database-tests.yml"
];

export default defineConfig({
  // Compile Lingui macros in .ts modules as the app does, so a service that
  // reads a `msg` table can be imported without stubbing the macro. Components
  // (.tsx) keep their tests' own `@lingui/react/macro` mocks: compiled, the
  // hooks would need an I18nProvider no component test renders.
  plugins: [moduleMacrosOnly(linguiWithoutIdQuery(lingui({ macroTransform: true })))],
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    // Each test file loading the app's modules afresh was nearly all of the
    // suite's time: the tests ran in 24 of its 400 seconds on CI. Files
    // that mock, stub or set the environment for nothing share loaded
    // modules instead; a file that does keeps its own, since a module
    // another file loaded first would ignore it.
    projects: [
      {
        extends: true,
        test: { name: "isolated", include: withoutDatabase(isolated) }
      },
      {
        extends: true,
        test: {
          name: "shared",
          include: withoutDatabase(shared),
          isolate: false
        }
      },
      {
        extends: true,
        test: {
          name: "database isolated",
          include: isolated.filter(
            (file) => usesDatabase(file) && !ALONE.includes(file)
          ),
          testTimeout: DATABASE_TEST_TIMEOUT,
          maxWorkers: DATABASE_WORKERS,
          sequence: DATABASE_GROUP,
          env: databaseEnv
        }
      },
      {
        extends: true,
        test: {
          name: "database",
          include: databaseCommunity.filter(
            (file) => !sharesStateAcrossTests(file)
          ),
          isolate: false,
          sequence: { concurrent: true, ...DATABASE_GROUP },
          testTimeout: DATABASE_TEST_TIMEOUT,
          maxWorkers: DATABASE_WORKERS,
          env: databaseEnv
        }
      },
      {
        extends: true,
        test: {
          name: "database sequential",
          include: databaseCommunity.filter(sharesStateAcrossTests),
          isolate: false,
          testTimeout: DATABASE_TEST_TIMEOUT,
          maxWorkers: DATABASE_WORKERS,
          sequence: DATABASE_GROUP,
          env: databaseEnv
        }
      },
      {
        extends: true,
        test: {
          name: "database alone",
          include: ALONE,
          testTimeout: DATABASE_TEST_TIMEOUT,
          maxWorkers: 1,
          sequence: { groupOrder: 2 },
          env: { ...databaseEnv, CARBON_EDITION: "enterprise" }
        }
      },
      {
        extends: true,
        test: {
          name: "database enterprise",
          include: databaseShared.filter(isEnterprise),
          isolate: false,
          testTimeout: DATABASE_TEST_TIMEOUT,
          maxWorkers: DATABASE_WORKERS,
          sequence: DATABASE_GROUP,
          env: { ...databaseEnv, CARBON_EDITION: "enterprise" }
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
    globalSetup: "./test/inngest-receiver.ts",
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
      // A real local database URL from the environment runs the database
      // tests (test/database); the stub is not a local host, so they skip.
      SUPABASE_DB_URL:
        process.env.SUPABASE_DB_URL ?? "postgresql://stub.invalid/postgres",
      SESSION_SECRET: "test",
      // No Redis outside the database tests, as on CI: a test that reaches it hangs here too, rather
      // than passing against a developer's local Redis and failing on CI.
      REDIS_URL: "redis://stub.invalid"
    }
  }
});
