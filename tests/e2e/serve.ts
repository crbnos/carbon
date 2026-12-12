// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What a run starts: the built ERP and the built MES, each as its own server,
// as they are deployed. e2e starts one command and waits for one address, the
// ERP's, so the MES is up before the ERP starts.
//
// The build is the checkout's (`apps/<app>/build`), or, when
// CARBON_TEST_ERP_IMAGE and CARBON_TEST_MES_IMAGE name them, the images a
// deployment runs.
// An image runs on this machine's network, which only Linux gives a container,
// so that is for CI.

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseEnv } from "node:util";
import { imageRun } from "@carbon/testing/app-image";

const root = resolve(import.meta.dirname, "../..");
const running: ChildProcess[] = [];

// Flags whose features the suite tests, which default to off.
const TESTED_FLAGS = ["receipt-serial-import"];

/** A static flags source (a data: URL) with `keys` on for everyone. */
function flagsOn(keys: string[]) {
  const flags = Object.fromEntries(
    keys.map((key) => [
      key,
      {
        state: "ENABLED",
        variants: { on: true, off: false },
        defaultVariant: "on"
      }
    ])
  );
  const doc = Buffer.from(JSON.stringify({ flags })).toString("base64");
  return `data:application/json;base64,${doc}`;
}

// The apps run with the tested flags on, unless the run names its own flags
// source in its environment (to test one turned off). Every way an app starts
// below passes this environment on, and it wins over the checkout's files.
process.env.CARBON_FLAGS_ENDPOINT ??= flagsOn(TESTED_FLAGS);

const images = {
  erp: process.env.CARBON_TEST_ERP_IMAGE,
  mes: process.env.CARBON_TEST_MES_IMAGE
};

/** `crbn test` gives the apps every setting of its own stack: then no env
 *  file of the checkout may add a dev stack's value. */
const ownStack = process.env.CARBON_TEST_STACK === "1";

/** The checkout's env files, as the dev servers read them. */
function envFiles() {
  if (ownStack) return {};
  const read = (file: string) =>
    existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
  return { ...read(`${root}/.env`), ...read(`${root}/.env.local`) };
}

/** Starts the image of `app` at `url`, with what its build is started with. */
function startImage(app: "erp" | "mes", url: string, image: string) {
  const { port } = new URL(url);
  const { args, env } = imageRun({
    image,
    name: `carbon-test-${app}-${port}`,
    files: envFiles(),
    run: { ...process.env, PORT: port, VERCEL_URL: url }
  });
  // Docker hands the container its signals, so stopping this stops it.
  return spawn("docker", args, {
    env: { ...process.env, ...env },
    stdio: "inherit"
  });
}

/** Starts `apps/<app>/build` at `url`. */
function startBuild(app: "erp" | "mes", url: string) {
  return spawn(
    process.execPath,
    [
      // The checkout's env files, as the dev servers read them.
      ...(ownStack
        ? []
        : [
            `--env-file-if-exists=${root}/.env`,
            `--env-file-if-exists=${root}/.env.local`
          ]),
      "./server/node.ts"
    ],
    {
      cwd: resolve(root, "apps", app),
      // These win over the files.
      env: { ...process.env, PORT: new URL(url).port, VERCEL_URL: url },
      stdio: "inherit"
    }
  );
}

/** Starts `app` at `url`; when one app stops, so does the run. */
function start(app: "erp" | "mes", url: string) {
  const image = images[app];
  const server = image ? startImage(app, url, image) : startBuild(app, url);
  server.on("exit", (code) => {
    stop();
    process.exitCode = code ?? 1;
  });
  running.push(server);
}

function stop() {
  for (const server of running) server.kill();
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

async function answers(url: string) {
  while (running.every((server) => server.exitCode === null)) {
    if (await fetch(`${url}/login`).catch(() => null)) return;
    await setTimeout(50);
  }
}

const { ERP_URL, MES_URL } = process.env;
if (!ERP_URL || !MES_URL) throw new Error("ERP_URL and MES_URL are not set");
start("mes", MES_URL);
await answers(MES_URL);
// The MES stopped before it answered: the run stops with it, not with the
// ERP alone and every MES test failing on a page that never opens.
if (running.some((server) => server.exitCode !== null)) {
  throw new Error("the MES stopped before it answered; see .e2e/app.log");
}
start("erp", ERP_URL);
// The rollback suite turns one tested flag off on a second ERP. The two
// children share every other flag, the mailbox, the session and the database.
const flagsOffErp = process.env.CARBON_TEST_FLAGS_OFF_ERP_URL;
if (flagsOffErp) {
  process.env.ERP_URL = flagsOffErp;
  process.env.CARBON_FLAGS_ENDPOINT = flagsOn(
    TESTED_FLAGS.filter((key) => key !== process.env.CARBON_TEST_DISABLED_FLAG)
  );
  start("erp", flagsOffErp);
}
