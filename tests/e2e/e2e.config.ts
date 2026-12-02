// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { randomInt } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { areasFilter } from "@carbon/testing/areas";
import { resultsTable } from "@carbon/testing/results-table";
import { web } from "@e2e-dev/web";
import type { E2EConfig } from "e2e";

// The suite tests the built ERP and the built MES together, in production
// mode, as they are deployed: the run starts both (`serve.ts`) on free ports,
// against this checkout's stack (`crbn up`, as its .env.local describes it).
// A test uses either app, or both. The dev servers are never tested.
//
// To test another instance, set CARBON_TEST_ERP_URL and the variables below:
// nothing is started.
const envFile = resolve(import.meta.dirname, "../../.env.local");
const local = existsSync(envFile)
  ? parseEnv(readFileSync(envFile, "utf8"))
  : {};
// The stack's API on its own port: the URL in .env.local may be a portless
// host, whose certificate Node does not trust.
const localApi = local.PORT_API
  ? `http://localhost:${local.PORT_API}`
  : local.SUPABASE_URL;
process.env.CARBON_TEST_EMAIL ??= local.DEV_BYPASS_EMAIL;

const elsewhere = process.env.CARBON_TEST_ERP_URL;
if (!elsewhere && !localApi) {
  throw new Error(
    "CARBON_TEST_ERP_URL is not set and the checkout has no .env.local: is the stack up?"
  );
}
// The run picks the ERP's port; this is the MES's. Workers load this file too
// and keep the one the run set.
if (!elsewhere) {
  process.env.CARBON_TEST_MES_URL ??= `http://127.0.0.1:${await freePort()}`;
}

// What the tests make up (faker) comes from one seed. Workers load this file
// too and keep the one the run picked.
if (!process.env.CARBON_TEST_SEED) {
  process.env.CARBON_TEST_SEED = String(randomInt(2 ** 31));
  console.log(`CARBON_TEST_SEED=${process.env.CARBON_TEST_SEED}`);
}

// The built ERP, where the run puts it. `{port}` is the free port the run
// picks for `http://127.0.0.1:0`. The MES is on the same host, and a cookie
// belongs to a host whatever its port, so one sign-in is both apps', as it is
// under a deployment's domain.
const ERP_URL = "http://127.0.0.1:{port}";
const builtApps = {
  url: "http://127.0.0.1:0",
  // The ports change each run; the saved session belongs to the apps.
  identity: "carbon",
  command: {
    executable: "node",
    args: ["serve.ts"],
    env: {
      NODE_ENV: "production",
      ERP_URL,
      MES_URL: process.env.CARBON_TEST_MES_URL ?? "",
      // No cookie domain: the session cookie is this host's alone.
      DOMAIN: "",
      // The sign-in shortcut, as on a dev server. Only a server whose
      // addresses are all this machine's takes it (`allowsBypassSignIn`).
      CARBON_TEST_SIGN_IN: "1",
      BOT_PROTECTION: "none",
      // Set: the apps are these images, not the checkout's build (serve.ts).
      CARBON_TEST_ERP_IMAGE: process.env.CARBON_TEST_ERP_IMAGE ?? "",
      CARBON_TEST_MES_IMAGE: process.env.CARBON_TEST_MES_IMAGE ?? "",
      // No mail leaves a run, whatever the checkout's env files can send with.
      RESEND_API_KEY: "",
      SMTP_HOST: "",
      ...(localApi ? { SUPABASE_URL: localApi } : {})
    },
    inheritEnv: ["PATH", "HOME"],
    log: ".e2e/app.log"
  }
};

// Where this suite's files can be read at the commit tested, set by CI.
const sourceRoot = process.env.CARBON_TEST_SOURCE_URL;

export default {
  tests: ["**/*.e2e.ts"],
  // Asks the apps for less motion: an animation a test does not look at
  // only slows a machine with no GPU (onboarding's background, on CI). The
  // runner's Chromium draws WebGL on the CPU, and `web()` takes no launch
  // flags to change that (e2e-inc/e2e#2228).
  targets: [
    {
      engine: web({ reducedMotion: "reduce" }),
      app: elsewhere ? { url: elsewhere } : builtApps
    }
  ],
  // With --changed-since, only the tests whose modules the change reaches.
  filters: [
    areasFilter({
      suite: "tests/e2e",
      modules: "apps/erp/app/modules",
      routes: "apps/erp/app/routes"
    })
  ],
  // The run as it goes, then two pages beside report.json: the long one
  // (summary.md) and one table (results.md), which CI posts on the pull request.
  reporters: [
    "list",
    "markdown",
    resultsTable({
      sourceUrl: sourceRoot
        ? (file, line) => `${sourceRoot}/${file}#L${line}`
        : undefined
    })
  ],
  // Every test makes its own records, so those of one file can run together.
  fullyParallel: true,
  // The machine's cores also serve the ERP, the MES and the database, so the
  // tests take half of them, and no more than 4. Measured: on CI's 4 cores,
  // 2 workers took 10m 39s, 3 took 15m 37s and 4 took 12m 46s, with more
  // tests timing out at each step; on 14 cores, 7 was slower than 4.
  workers: Math.min(4, Math.max(1, Math.floor(availableParallelism() / 2))),
  // The longest test (a picking list: a supplier, three parts, an invoice, a
  // job and its release) takes 68 s on a laptop and ran out of 120 s on CI's
  // machine, which is about twice as slow, with every step passing.
  timeout: 240_000,
  // A list can take seconds to load while other tests post.
  assertionTimeout: 15_000,
  // A run that hangs ends here with its report written, before CI's job limit
  // (60 minutes) ends it with none. Every test on one of CI's machines takes
  // about 15 minutes.
  maxDuration: 30 * 60_000
} satisfies E2EConfig;

function freePort(): Promise<number> {
  return new Promise((found, failed) => {
    const server = createServer();
    server.once("error", failed);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        address && typeof address === "object"
          ? found(address.port)
          : failed(new Error("no free port"))
      );
    });
  });
}
