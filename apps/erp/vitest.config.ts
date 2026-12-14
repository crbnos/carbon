// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { datasetAssets, linguiWithoutIdQuery, moduleMacrosOnly } from "@carbon/dev/vite";
import { lingui } from "@lingui/vite-plugin";
import { configDefaults, defineConfig } from "vitest/config";

// The files that load modules of their own: they mock one, or replace a global
// that one reads as it loads. A module another file loaded first would ignore it.
const ISOLATED = [
  "app/modules/shared/implementation-signals.server.test.ts",
  "app/routes/api+/login.verify-code.test.ts",
  "app/routes/x+/invoicing+/charges.$id.test.ts",
  "app/routes/x+/purchasing+/_index.test.ts",
  "app/routes/x+/reports+/statement-ledger-drawers.test.ts"
];

export default defineConfig({
  // Compile Lingui macros in .ts modules as the app does, so a service that
  // reads a `msg` table can be imported without stubbing the macro. Components
  // (.tsx) keep their tests' own `@lingui/react/macro` mocks: compiled, the
  // hooks would need an I18nProvider no component test renders.
  plugins: [datasetAssets(), moduleMacrosOnly(linguiWithoutIdQuery(lingui({ macroTransform: true })))],
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    // Each test file loading the app's modules afresh was nearly all of the
    // suite's time: the tests ran in 24 of its 400 seconds on CI. So files
    // share loaded modules, but for the ones in ISOLATED.
    environment: "../../packages/config/environment.ts",
    setupFiles: ["./vitest-setup.ts"],
    projects: [
      {
        extends: true,
        test: { name: "isolated", include: ISOLATED }
      },
      {
        extends: true,
        test: {
          name: "shared",
          include: ["app/**/*.test.{ts,tsx}"],
          exclude: [...configDefaults.exclude, ...ISOLATED],
          isolate: false
        }
      }
    ],
    passWithNoTests: true,
    // A passing test's logs are its failure paths working: shown only when it fails.
    silent: "passed-only",
    // A test that asserts nothing fails.
    expect: { requireAssertions: true },
    // @carbon/env throws at import time when these are unset; tests that
    // transitively import a module barrel (e.g. modules/shared) hit it.
    // Stub values that satisfy "is set" without enabling any side-effects.
    env: {
      INNGEST_SIGNING_KEY: "test",
      INNGEST_EVENT_KEY: "test",
      INNGEST_EVENT_API_BASE_URL: "http://127.0.0.1:9",
      // Nothing listens there, so a request a test did not stub fails on every
      // machine, whatever runs on the developer's port 80.
      SUPABASE_URL: "http://127.0.0.1:9",
      SUPABASE_ANON_KEY: "test",
      SUPABASE_SERVICE_ROLE_KEY: "test",
      SUPABASE_API_URL: "http://127.0.0.1:9",
      SUPABASE_DB_URL: "postgresql://stub.invalid/postgres",
      SESSION_SECRET: "test",
      // No Redis, as on CI: a test that reaches it hangs here too, rather than
      // passing against a developer's local Redis and failing on CI.
      REDIS_URL: "redis://stub.invalid"
    }
  }
});
