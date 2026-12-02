// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What a run starts: the built ERP and the built MES, each as its own server,
// as they are deployed. e2e starts one command and waits for one address, the
// ERP's, so the MES is up before the ERP starts.

import { type ChildProcess, spawn } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout } from "node:timers/promises";

const root = resolve(import.meta.dirname, "../..");
const running: ChildProcess[] = [];

/** Starts `apps/<app>/build` at `url`; when one app stops, so does the run. */
function start(app: "erp" | "mes", url: string) {
  const server = spawn(
    process.execPath,
    [
      // The checkout's env files, as the dev servers read them.
      `--env-file-if-exists=${root}/.env`,
      `--env-file-if-exists=${root}/.env.local`,
      "./server/node.ts"
    ],
    {
      cwd: resolve(root, "apps", app),
      // These win over the files.
      env: { ...process.env, PORT: new URL(url).port, VERCEL_URL: url },
      stdio: "inherit"
    }
  );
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
start("erp", ERP_URL);
