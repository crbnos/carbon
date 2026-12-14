// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { execFile } from "node:child_process";
import { randomInt } from "node:crypto";
import { glob, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { parseEnv, promisify } from "node:util";
import { getWorkerConcurrency } from "@carbon/config/machine";
import { reachedTests } from "@carbon/testing/areas";
import { defineConfig } from "@playwright/test";

// The suite tests the built ERP and the built MES together, in production
// mode, as they are deployed: the run starts both (`serve.ts`) on free ports,
// against this checkout's stack (`crbn up`, as its .env.local describes it).
// A test uses either app, or both. The dev servers are never tested.
//
// To test another instance, set CARBON_TEST_ERP_URL and the variables below:
// nothing is started. `crbn test --e2e` starts the apps itself and sets them.
//
// Playwright loads this file in the runner and again in every worker: what a
// run picks once (ports, the seed, the tests a change reaches) goes into the
// environment the workers inherit, and a worker keeps the run's value.
const repository = resolve(import.meta.dirname, "../..");
const local = parseEnv(
  await readFile(join(repository, ".env.local"), "utf8").catch(() => "")
);
// The stack's API on its own port: the URL in .env.local may be a portless
// host, whose certificate Node does not trust.
const localApi = local.PORT_API
  ? `http://localhost:${local.PORT_API}`
  : local.SUPABASE_URL;
if (local.DEV_BYPASS_EMAIL)
  process.env.CARBON_TEST_EMAIL ??= local.DEV_BYPASS_EMAIL;

const elsewhere = process.env.CARBON_TEST_ERP_URL;
if (!elsewhere && !localApi) {
  throw new Error(
    "CARBON_TEST_ERP_URL is not set and the checkout has no .env.local: is the stack up?"
  );
}
// The ERP and the MES on the same host: a cookie belongs to a host whatever
// its port, so one sign-in is both apps', as it is under a deployment's domain.
if (!elsewhere) {
  process.env.CARBON_TEST_BUILT_ERP_URL ??= `http://127.0.0.1:${await freePort()}`;
  process.env.CARBON_TEST_MES_URL ??= `http://127.0.0.1:${await freePort()}`;
}
const erpUrl = elsewhere ?? process.env.CARBON_TEST_BUILT_ERP_URL ?? "";

// What the tests make up (faker) comes from one seed.
if (!process.env.CARBON_TEST_SEED) {
  process.env.CARBON_TEST_SEED = String(randomInt(2 ** 31));
  console.log(`CARBON_TEST_SEED=${process.env.CARBON_TEST_SEED}`);
}

// With CARBON_TEST_CHANGED_SINCE (`crbn test --e2e -- --changed-since <ref>`),
// only the tests whose modules the change reaches.
const since = process.env.CARBON_TEST_CHANGED_SINCE;
if (since && process.env.CARBON_TEST_REACHED === undefined) {
  process.env.CARBON_TEST_REACHED = JSON.stringify(
    (await changedTests(since)) ?? null
  );
}
const changeReached: string[] | null = JSON.parse(
  process.env.CARBON_TEST_REACHED ?? "null"
);
// With CARBON_TEST_ALSO (`--also <files>`), these test files run beside the
// change's: the ones that failed in the run before.
const also = (process.env.CARBON_TEST_ALSO ?? "")
  .split(",")
  .filter(Boolean)
  .map((file) => `tests/e2e/${file}`);
const reached = changeReached && [...new Set([...changeReached, ...also])];

export default defineConfig({
  testDir: import.meta.dirname,
  outputDir: resolve(import.meta.dirname, ".e2e/results"),
  // Each worker signs a new person up and sets up a company of its own
  // (`workerSession` in `test.ts`), so the tests of two workers never meet.
  testMatch: reached ?? "**/*.e2e.ts",
  use: {
    baseURL: erpUrl,
    // The browser's language and region, as the tests read dates ("Dec 15,
    // 2026") and money ("$1,500.00"); else the machine's own decides.
    locale: "en-US",
    // The browser's clock in UTC, as in CI's container: a date the tests read
    // is the same day on every machine.
    timezoneId: "UTC",
    // Asks the apps for less motion: an animation a test does not look at
    // only slows a machine with no GPU (onboarding's background, on CI).
    reducedMotion: "reduce",
    // Every action and page load has 30 s, as the suite's tests were written for.
    actionTimeout: 30_000,
    navigationTimeout: 30_000,
    // Actions and screenshots, kept when a test fails. Without each action's
    // DOM snapshot, which took most of tracing's time: the same 22 tests
    // summed 284 s against 390 s with them. Playwright then records no
    // network either: a failed test's requests are its "network" attachment
    // (`network` in @carbon/testing).
    trace: { mode: "retain-on-failure", snapshots: false },
    launchOptions: {
      args: [
        // No GPU to use in the runner's container (Linux: CI, and `crbn test`
        // off macOS): drawing in Chromium's own process skips its software
        // GPU process, a fifth of the run. Mesa's llvmpipe in its place
        // (--use-angle=gl --ignore-gpu-blocklist under Xvfb), faster for
        // WebGL, drew these 2D pages slower: 25 tests summed 597-866 s against
        // 502-631 s; the whole suite on Blacksmith's 4 machines, 1,067 s of
        // test steps against 969 s. On a Mac the browser runs outside
        // Docker and draws with the GPU; turned off there, 25 tests took
        // 443-519 s summed against 381-396 s, and one timed out.
        ...(process.platform === "linux" ? ["--disable-gpu"] : []),
        // Apps on this machine reach nothing else: a page's calls out (Loom's
        // video in each introduction, which page loads waited for; Sentry;
        // favicons) fail at once. The stack and the apps are on 127.0.0.1,
        // which the rules leave out. An instance elsewhere keeps its network.
        ...(["127.0.0.1", "localhost"].includes(new URL(erpUrl).hostname)
          ? [
              "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE *.localhost"
            ]
          : [])
      ]
    }
  },
  // One more try in CI; CI's own runs pass --retries 0.
  retries: process.env.CI ? 1 : 0,
  webServer: elsewhere
    ? undefined
    : {
        // `serve.ts` starts the MES, then the ERP, and Playwright waits for
        // the ERP's address. The apps' output goes to .e2e/app.log.
        command: "mkdir -p .e2e && node serve.ts > .e2e/app.log 2>&1",
        cwd: import.meta.dirname,
        url: `${erpUrl}/login`,
        reuseExistingServer: false,
        timeout: 120_000,
        // serve.ts stops the apps it started, a container included; Playwright
        // otherwise kills it at once and a container keeps running.
        gracefulShutdown: { signal: "SIGTERM", timeout: 15_000 },
        env: {
          NODE_ENV: "production",
          ERP_URL: erpUrl,
          MES_URL: process.env.CARBON_TEST_MES_URL ?? "",
          // No cookie domain: the session cookie is this host's alone.
          DOMAIN: "",
          // The sign-in shortcut, as on a dev server. Only a server whose
          // addresses are all this machine's takes it (`allowsBypassSignIn`).
          CARBON_TEST_SIGN_IN: "1",
          BOT_PROTECTION: "none",
          // No mail leaves a run, whatever the checkout's env files can send with.
          RESEND_API_KEY: "",
          SMTP_HOST: "",
          ...(localApi ? { SUPABASE_URL: localApi } : {})
        }
      },
  // The run as it goes, printed by Vitest's own reporter as the integration
  // run is, then the results CI posts on the pull request: report.json and
  // the table, results.md. A browser test is slow past 15 s, not 300 ms.
  reporter: [
    ["@carbon/testing/vitest-reporter", { slowTestThreshold: 15_000 }],
    [
      "@carbon/testing/results-table",
      {
        outputDir: resolve(import.meta.dirname, ".e2e"),
        // Where this suite's files can be read at the commit tested, set by CI.
        sourceRoot: process.env.CARBON_TEST_SOURCE_URL
      }
    ]
  ],
  // Every test makes its own records, so those of one file can run together.
  fullyParallel: true,
  // A worker's browser, in Docker, took 2 cores and 1.4 GB (4 workers: 665% CPU
  // while busy, 5.7 GB at most), and the ERP, the MES and the database share
  // the rest. Measured: on CI's 4 cores 2 workers beat 3 and 4; on 16, 8 ran
  // each test as fast as 2 did on 4. More than 8 is not measured yet. A
  // machine busy with other work gets fewer: a test times out on a machine
  // too loaded to answer it.
  // The stack's containers took 2.1 cores for 5 workers, with peaks well
  // above: with Docker held to 1 core 149 tests took 13 min 24 s, with 8
  // they took 9 min 29 s.
  workers: getWorkerConcurrency("e2e", {
    cores: 2,
    memoryGB: 1.5,
    dockerCores: 0.5,
    max: 8
  }),
  // The longest test (a picking list: a supplier, three parts, an invoice, a
  // job and its release) takes 68 s on a laptop and ran out of 120 s on CI's
  // machine, which is about twice as slow, with every step passing.
  timeout: 240_000,
  // A list can take seconds to load while other tests post.
  expect: { timeout: 15_000 },
  // A run that hangs ends here with its report written, before CI's job limit
  // (60 minutes) ends it with none. Every test on one of CI's machines takes
  // about 15 minutes.
  globalTimeout: 30 * 60_000
});

/** The test files the change since `ref` reaches, from the repository root;
 *  undefined when it reaches every test. */
async function changedTests(ref: string): Promise<string[] | undefined> {
  const git = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)("git", args, {
      cwd: repository,
      encoding: "utf8"
    });
    return stdout.split("\0").filter(Boolean);
  };
  const [base = ref] = await git("merge-base", ref, "HEAD");
  const [diffed, untracked] = await Promise.all([
    git(
      "diff",
      "--name-only",
      "--no-renames",
      "--no-ext-diff",
      "-z",
      base.trim(),
      "--"
    ),
    git("ls-files", "--others", "--exclude-standard", "--full-name", "-z")
  ]);
  const changed = [...diffed, ...untracked];
  const list = (patterns: string[]) =>
    Array.fromAsync(glob(patterns, { cwd: repository }));
  const [testFiles, suiteFiles] = await Promise.all([
    list(["tests/e2e/*/*.e2e.ts"]),
    list([
      "tests/e2e/*.ts",
      "tests/e2e/*/*.e2e.ts",
      "tests/e2e/records/**/*.ts"
    ])
  ]);
  // What the filter reads, read first: the suite's files and the changed
  // routes. A route that is gone stays unread, and reaches every test.
  const routes = changed.filter((path) =>
    path.startsWith("apps/erp/app/routes/")
  );
  const contents = new Map<string, string>();
  await Promise.all(
    [...suiteFiles, ...routes].map(async (path) => {
      const text = await readFile(join(repository, path), "utf8").catch(
        () => undefined
      );
      if (text !== undefined) contents.set(path, text);
    })
  );
  const { files, note } = reachedTests(
    {
      suite: "tests/e2e",
      modules: "apps/erp/app/modules",
      routes: "apps/erp/app/routes"
    },
    changed,
    testFiles,
    (path) => {
      const text = contents.get(path);
      if (text === undefined) throw new Error(`no file ${path}`);
      return text;
    }
  );
  console.log(note);
  return files?.map((file) => join(repository, file));
}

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
