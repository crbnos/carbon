// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { execFileSync } from "node:child_process";
import { availableParallelism, cpus } from "node:os";

/** What this machine has free now, to decide how many workers to start. */
export interface Machine {
  /** The cores this process may use: its CPU affinity, and on Linux the
   *  cgroup quota a container sets (libuv's uv_available_parallelism). */
  cores: number;
  /** Of those, the ones nothing else was using during a short sample. */
  idleCores: number;
  /** Memory the OS can give out: on macOS free, inactive and purgeable
   *  pages, on Linux MemAvailable and the cgroup's limit
   *  (uv_get_available_memory). os.freemem() counts only free pages. */
  memoryGB: number;
  /** Docker's VM where it is not this machine (Docker Desktop, OrbStack):
   *  what runs in a container is bounded by it too. */
  docker?: { cores: number; memoryGB: number };
}

/** What one worker takes, measured, and where more of them stopped helping. */
export interface WorkerCost {
  cores: number;
  memoryGB: number;
  /** Past this, workers wait on something no machine adds: one database's
   *  locks, one app server. */
  max?: number;
  /** The workers' heavy part runs in Docker (browsers, the database). */
  inDocker?: boolean;
}

const GB = 2 ** 30;

/**
 * Reads the machine, at once: a config that has to know its workers (most
 * packages' vitest configs are CommonJS, which has no top-level await) runs
 * nothing else until it does. The CPU sample sleeps the thread in the kernel
 * (Atomics.wait, a futex), so the wait costs no CPU.
 */
export function readMachine({ docker = false, sampleMs = 200 } = {}): Machine {
  const before = cpuTimes();
  const vm = docker ? readDocker() : undefined;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, sampleMs);
  const after = cpuTimes();
  const elapsed = after.total - before.total;
  const idleShare = elapsed > 0 ? (after.idle - before.idle) / elapsed : 1;
  const cores = availableParallelism();
  return {
    cores,
    idleCores: cores * idleShare,
    memoryGB: process.availableMemory() / GB,
    docker: vm
  };
}

/** How many workers the machine runs well now, and why that many. */
export function workersFor(machine: Machine, cost: WorkerCost) {
  const vm = cost.inDocker ? machine.docker : undefined;
  const cores = Math.round(Math.min(machine.idleCores, vm?.cores ?? Infinity));
  const memory = Math.min(machine.memoryGB, vm?.memoryGB ?? Infinity);
  let count = Math.floor(cores / cost.cores);
  let by = "cores";
  const byMemory = Math.floor(memory / cost.memoryGB);
  if (byMemory < count) {
    count = byMemory;
    by = "memory";
  }
  if (cost.max !== undefined && cost.max < count) {
    count = cost.max;
    by = `its cap of ${cost.max}`;
  }
  const vmNote = vm
    ? `; Docker ${vm.cores} cores, ${vm.memoryGB.toFixed(1)} GB`
    : "";
  const reason =
    `${machine.cores} cores, ${machine.idleCores.toFixed(1)} idle, ` +
    `${machine.memoryGB.toFixed(1)} GB free${vmNote}: limited by ${by}`;
  return { count: Math.max(1, count), reason };
}

/**
 * The workers for `name` in this run: CARBON_<NAME>_WORKERS when set (by a
 * person, or by this run's first decision, which child processes inherit
 * instead of deciding again), else read from the machine and said once.
 */
export function getWorkerConcurrency(
  name: string,
  cost: WorkerCost,
  { log = console.log }: { log?: (line: string) => void } = {}
): number {
  const key = `CARBON_${name.toUpperCase().replace(/\W/g, "_")}_WORKERS`;
  const set = Number(process.env[key]);
  if (Number.isInteger(set) && set > 0) return set;
  const { count, reason } = workersFor(
    readMachine({ docker: cost.inDocker }),
    cost
  );
  process.env[key] = String(count);
  log(`${name}: ${count} workers (${reason})`);
  return count;
}

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

function readDocker(): Machine["docker"] {
  try {
    const stdout = execFileSync(
      "docker",
      ["info", "--format", "{{.NCPU}} {{.MemTotal}}"],
      { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] }
    );
    const [cores, bytes] = stdout.trim().split(" ").map(Number);
    if (!cores || !bytes) return undefined;
    return { cores, memoryGB: bytes / GB };
  } catch {
    return undefined;
  }
}
