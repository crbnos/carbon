// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { mkdir, open, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

/**
 * Every test of a run shares one company. A test that changes one of its
 * settings (`*.settings.e2e.ts`) takes the company alone: it waits for the
 * tests running to end, and no other test starts until it ends. Every other
 * test shares it. One lock per run, in a folder of the run's own, which every
 * worker of the run (all on this machine) sees: a file per test that shares
 * the company, and one `alone` file. A test waiting to be alone keeps new ones
 * from starting, so it is never starved.
 *
 * There is no lock in Node: a file made only if it is not there (`wx`) is
 * one, and a wait looks again every quarter second.
 */
export async function holdCompany(
  folder: string,
  { alone }: { alone: boolean }
): Promise<() => Promise<void>> {
  await mkdir(folder, { recursive: true });
  const aloneFile = join(folder, "alone");
  const sharers = async () =>
    (await readdir(folder)).filter((name) => name !== "alone");

  if (alone) {
    while (!(await made(aloneFile))) await wait(250);
    while ((await sharers()).length > 0) await wait(250);
    return () => rm(aloneFile, { force: true });
  }

  const mine = join(folder, `shared-${process.pid}-${crypto.randomUUID()}`);
  for (;;) {
    while (await exists(folder, "alone")) await wait(250);
    await (await open(mine, "wx")).close();
    // A test that came to be alone in the meantime goes first.
    if (!(await exists(folder, "alone"))) break;
    await rm(mine, { force: true });
  }
  return () => rm(mine, { force: true });
}

/** Makes `file`; false when it is already there. */
async function made(file: string) {
  try {
    await (await open(file, "wx")).close();
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

async function exists(folder: string, name: string) {
  return (await readdir(folder)).includes(name);
}
