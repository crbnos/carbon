// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type ChildProcess, fork } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** A source file served in place of the one on disk, by absolute path. */
export type Swap = { file: string; text: string };

export type HostRequest =
  | { kind: "run"; files: string[]; names: string | null; swap: Swap | null }
  | { kind: "related"; file: string };
export type HostReply =
  | { kind: "ready" }
  | { kind: "outcome"; tests: [string, boolean][] }
  | { kind: "files"; files: string[] }
  | { kind: "error"; message: string };

/**
 * What a run found: each test it ran, by "absolute file :: full name", and
 * whether it passed. Null when the run did not finish in time: a mutant that
 * loops forever, or the budget ending.
 */
export type RunResult = Map<string, boolean> | null;

const HOST = fileURLToPath(new URL("./engine-host.ts", import.meta.url));
// The host is TypeScript: it loads through oxc-node, whatever loader (oxnode,
// Vitest's own runner) the parent was started with.
const LOADER = pathToFileURL(
  join(
    dirname(
      createRequire(import.meta.url).resolve("@oxc-node/core/package.json")
    ),
    "register.mjs"
  )
).href;

/**
 * A Vitest instance for one package, in a child process of its own. A mutant
 * is served from memory, so the working tree never changes. A run that passes
 * its deadline kills the child and its workers, and the next run starts a new
 * one.
 */
export function openEngine(root: string) {
  // A package config may split its tests into projects, each with its own
  // Vite server that never sees plugins handed to createVitest. This config
  // extends the package's own and adds the host's plugin at the root, which
  // every project with `extends: true` inherits.
  const dir = mkdtempSync(join(tmpdir(), "test-weight-"));
  const own = ["vitest.config.ts", "vitest.config.mts", "vite.config.ts"]
    .map((file) => join(root, file))
    .find((file) => existsSync(file));
  const config = join(dir, "vitest.config.mts");
  writeFileSync(
    config,
    [
      `import { mergeConfig } from ${JSON.stringify(createRequire(import.meta.url).resolve("vitest/config"))};`,
      own ? `import base from ${JSON.stringify(own)};` : "const base = {};",
      "export default mergeConfig(base, { plugins: [globalThis.__testWeightSwap] });"
    ].join("\n")
  );
  let child: ChildProcess | null = null;
  let ready: Promise<void> | null = null;
  let next = 1;
  const waiting = new Map<number, (reply: HostReply) => void>();

  function start() {
    // Its own process group: killing the group stops the test workers too.
    const process_ = fork(HOST, [root, config], {
      execArgv: ["--import", LOADER],
      detached: true,
      stdio: ["ignore", "ignore", "inherit", "ipc"]
    });
    child = process_;
    ready = new Promise((resolve, reject) => {
      process_.once("exit", (code) =>
        reject(new Error(`test-weight engine for ${root} exited (${code})`))
      );
      waiting.set(0, () => resolve());
    });
    process_.on(
      "message",
      ({ id, reply }: { id: number; reply: HostReply }) => {
        waiting.get(id)?.(reply);
        waiting.delete(id);
      }
    );
    process_.on("exit", () => {
      if (child === process_) child = null;
    });
  }

  function kill() {
    const pid = child?.pid;
    child = null;
    ready = null;
    waiting.clear();
    if (pid) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }

  async function ask(
    request: HostRequest,
    deadlineMs: number
  ): Promise<HostReply | null> {
    if (!child) start();
    await ready;
    const id = next++;
    const reply = new Promise<HostReply>((resolve) => waiting.set(id, resolve));
    child?.send({ id, request });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), deadlineMs);
    });
    const answer = await Promise.race([reply, late]);
    clearTimeout(timer);
    if (answer === null) kill();
    if (answer?.kind === "error") throw new Error(answer.message);
    return answer;
  }

  return {
    /** Runs `files`, only the tests `names` selects, with `swap` served. */
    async run(
      files: string[],
      names: string | null,
      swap: Swap | null,
      deadlineMs: number
    ): Promise<RunResult> {
      const reply = await ask({ kind: "run", files, names, swap }, deadlineMs);
      return reply?.kind === "outcome" ? new Map(reply.tests) : null;
    },
    /** The test files that import `file`, directly or through other modules. */
    async related(file: string, deadlineMs: number): Promise<string[] | null> {
      const reply = await ask({ kind: "related", file }, deadlineMs);
      return reply?.kind === "files" ? reply.files : null;
    },
    close() {
      kill();
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

export type Engine = ReturnType<typeof openEngine>;
