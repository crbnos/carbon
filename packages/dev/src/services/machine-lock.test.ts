// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { takeMachineLock } from "./machine-lock.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

it("a second run waits for the first, says whose it is, and goes once it ends", async () => {
  vi.stubEnv("CI", "");
  const dir = mkdtempSync(join(tmpdir(), "crbn-lock-"));
  const first = await takeMachineLock("e2e", "run in carbon-a", () => {}, dir);

  const said: string[] = [];
  let took = false;
  const second = takeMachineLock(
    "e2e",
    "run in carbon-b",
    (line) => said.push(line),
    dir
  ).then((lock) => {
    took = true;
    return lock;
  });
  await vi.waitFor(() =>
    expect(said).toEqual(["e2e: waiting for run in carbon-a to finish"])
  );
  expect(took).toBe(false);

  first.release();
  const lock = await second;
  expect(took).toBe(true);
  lock.release();
});

it("takes no lock on a CI runner, which holds one run", async () => {
  vi.stubEnv("CI", "true");
  const dir = mkdtempSync(join(tmpdir(), "crbn-lock-"));
  const first = await takeMachineLock("e2e", "a", () => {}, dir);
  const said: string[] = [];
  await takeMachineLock("e2e", "b", (line) => said.push(line), dir);
  expect(said).toEqual([]);
  first.release();
});
