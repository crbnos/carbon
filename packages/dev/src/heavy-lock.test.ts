// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const script = fileURLToPath(new URL("../bin/heavy-lock", import.meta.url));
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "heavy-lock-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

// As on a laptop: CI runs the command without the lock (the last test).
const run = (...args: string[]) => runWith({ CI: "" }, ...args);

const runWith = (env: Record<string, string>, ...args: string[]) => {
  const started = performance.now();
  const child = spawn(script, args, {
    env: { ...process.env, HOME: home, ...env }
  });
  return new Promise<{ code: number | null; ms: number }>((resolve) =>
    child.on("exit", (code) =>
      resolve({ code, ms: performance.now() - started })
    )
  );
};

// tsc replaces its process (execve), which drops every inherited fd, so the
// lock must be held by heavy-lock itself, not by the command.
it("holds the lock while a command that replaces its process runs", async () => {
  const first = run(
    process.execPath,
    "-e",
    "process.execve('/bin/sleep', ['sleep', '1.5'])"
  );
  await new Promise((r) => setTimeout(r, 300));
  const second = await run("true");
  expect(second.code).toBe(0);
  expect(second.ms).toBeGreaterThan(900);
  expect((await first).code).toBe(0);
});

it("passes the command's exit code through", async () => {
  expect((await run("sh", "-c", "exit 7")).code).toBe(7);
});

it("runs the command straight away in CI, the lock held or not", async () => {
  const first = run("sleep", "1.5");
  await new Promise((r) => setTimeout(r, 300));
  const second = await runWith({ CI: "true" }, "true");
  expect(second.code).toBe(0);
  expect(second.ms).toBeLessThan(900);
  expect((await first).code).toBe(0);
});

// The erp typecheck runs generate:mcp and tsrs under heavy-lock itself, so a
// heavy-lock around it would wait forever on its own children.
it("runs a nested call straight away while its parent holds the lock", async () => {
  const nested = await run("sh", "-c", `"${script}" true`);
  expect(nested.code).toBe(0);
  expect(nested.ms).toBeLessThan(900);
});

it("still waits when the holder it names has ended", async () => {
  const ended = spawn("true");
  await new Promise((r) => ended.on("exit", r));
  const first = run("sleep", "1.5");
  await new Promise((r) => setTimeout(r, 300));
  const second = await runWith(
    { CI: "", CARBON_HEAVY_LOCK_HOLDER: String(ended.pid) },
    "true"
  );
  expect(second.code).toBe(0);
  expect(second.ms).toBeGreaterThan(900);
  expect((await first).code).toBe(0);
});
