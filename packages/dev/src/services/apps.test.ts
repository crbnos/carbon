// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "pathe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PortMap } from "../worktree.js";
import {
  assemblerCargoTargetDir,
  assemblerMissingPrerequisite,
  cargoBinary,
  type MachineProbe,
  missingAssemblerDependencies,
  spawnApps,
  spawnEmailPreview,
  stopAuxApps,
  whenAuxAppExits
} from "./apps.js";

// A stand-in "dev server": a real child process we can make crash on demand.
// It appends its app id to a shared log on every launch (so the test can count
// restarts), exits 0 on SIGTERM/SIGINT (clean shutdown), and otherwise:
//   mode "crash"   -> always exit 1 (perpetual crash loop)
//   mode "flaky"   -> exit 1 until it has launched > crashTimes, then stay up
//   mode "healthy" -> stay up until signaled
const DEV_SERVER = `
const fs = require("node:fs");
const [, , app, log, mode, crashTimes] = process.argv;
fs.appendFileSync(log, app + "\\n");
const launches = fs.readFileSync(log, "utf8").split("\\n").filter((l) => l === app).length;
const quit = () => process.exit(0);
process.on("SIGTERM", quit);
process.on("SIGINT", quit);
if (mode === "crash") process.exit(1);
if (mode === "flaky" && launches <= Number(crashTimes)) process.exit(1);
setInterval(() => {}, 1 << 30);
`;

const ports = { PORT_ERP: 39001, PORT_MES: 39002 } as unknown as PortMap;

let tmpRoot: string;
let scriptPath: string;
let logPath: string;
let active: { controller: AbortController; done: Promise<void> } | undefined;
let stderr: string[];

const countLaunches = (app: string): number =>
  existsSync(logPath)
    ? readFileSync(logPath, "utf8")
        .split("\n")
        .filter((l) => l === app).length
    : 0;

const waitFor = async (
  pred: () => boolean,
  { timeout = 12_000, interval = 25 } = {}
): Promise<void> => {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeout) throw new Error("waitFor: timed out");
    await new Promise((r) => setTimeout(r, interval));
  }
};

const startStack = (cfg: {
  apps: string[];
  modes: Record<string, string>;
  crashTimes?: Record<string, number>;
}) => {
  const controller = new AbortController();
  const done = spawnApps({
    root: tmpRoot,
    apps: cfg.apps,
    ports,
    portless: false,
    signal: controller.signal,
    command: ({ id }) => ({
      file: process.execPath,
      args: [
        scriptPath,
        id,
        logPath,
        cfg.modes[id] ?? "healthy",
        String(cfg.crashTimes?.[id] ?? 0)
      ]
    })
  });
  active = { controller, done };
  return { controller, done };
};

describe("spawnApps supervisor (integration)", () => {
  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "carbon-apps-"));
    mkdirSync(join(tmpRoot, "apps", "erp"), { recursive: true });
    mkdirSync(join(tmpRoot, "apps", "mes"), { recursive: true });
    scriptPath = join(tmpRoot, "dev-server.cjs");
    logPath = join(tmpRoot, "launches.log");
    writeFileSync(scriptPath, DEV_SERVER);
    stderr = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      stderr.push(String(chunk));
      return true;
    });
  });

  afterEach(async () => {
    active?.controller.abort();
    await active?.done.catch(() => {});
    active = undefined;
    vi.restoreAllMocks();
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("auto-recovers a flaky dev server and leaves it running", async () => {
    const { controller, done } = startStack({
      apps: ["erp"],
      modes: { erp: "flaky" },
      crashTimes: { erp: 2 } // crash twice, then stay up on the 3rd launch
    });

    // Restarts through both crashes and reaches a healthy 3rd launch.
    await waitFor(() => countLaunches("erp") === 3);

    // It stays at 3 — the supervisor stops restarting once it's healthy.
    await new Promise((r) => setTimeout(r, 400));
    expect(countLaunches("erp")).toBe(3);
    expect(stderr.join("")).toContain(
      "erp dev server exited (code 1); restarting"
    );
    expect(stderr.join("")).not.toContain("giving up");

    controller.abort();
    await expect(done).resolves.toBeUndefined();
  }, 20_000);

  it("restarts only the crashed app; the sibling is untouched", async () => {
    const { controller, done } = startStack({
      apps: ["erp", "mes"],
      modes: { erp: "flaky", mes: "healthy" },
      crashTimes: { erp: 1 } // erp crashes once then recovers
    });

    await waitFor(() => countLaunches("erp") === 2);
    // mes was started exactly once and never bounced.
    expect(countLaunches("mes")).toBe(1);
    await new Promise((r) => setTimeout(r, 300));
    expect(countLaunches("mes")).toBe(1);

    controller.abort();
    await expect(done).resolves.toBeUndefined();
  }, 20_000);

  it("gives up after a crash loop, with real backoff, and tears down", async () => {
    const start = Date.now();
    const { done } = startStack({
      apps: ["erp"],
      modes: { erp: "crash" } // never recovers
    });

    // No abort needed — give-up triggers teardown internally and resolves.
    await expect(done).resolves.toBeUndefined();
    const elapsed = Date.now() - start;

    // initial launch + 3 restarts, then give up on the 4th crash — no 5th.
    expect(countLaunches("erp")).toBe(4);
    const out = stderr.join("");
    expect(out).toContain("restarting in 500ms");
    expect(out).toContain("restarting in 1000ms");
    expect(out).toContain("restarting in 2000ms");
    expect(out).toContain(
      "erp dev server crashed 4× in 10s (code 1); giving up"
    );
    expect(out).toContain("stopping apps…");

    // Real exponential backoff means it can't have given up faster than
    // 500 + 1000 + 2000 ms.
    expect(elapsed).toBeGreaterThanOrEqual(3_400);
  }, 20_000);
});

describe("aux app lifecycle", () => {
  let root: string;
  let script: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "carbon-aux-"));
    mkdirSync(join(root, "packages", "documents"), { recursive: true });
    script = join(root, "aux.cjs");
    writeFileSync(script, "setInterval(() => {}, 1 << 30);\n");
  });

  afterEach(() => {
    stopAuxApps();
    rmSync(root, { recursive: true, force: true });
  });

  const spawnFake = (args: string[] = [script]) =>
    spawnEmailPreview({
      root,
      ports: { PORT_EMAIL: 39003 } as unknown as PortMap,
      command: () => ({ file: process.execPath, args })
    });

  it("stopAuxApps kills a running aux child (the --run teardown path)", async () => {
    const child = spawnFake();
    await waitFor(() => typeof child.pid === "number");
    expect(child.nodeChildProcess.exitCode).toBeNull();

    stopAuxApps();

    const node = child.nodeChildProcess;
    await waitFor(() => node.exitCode !== null || node.signalCode !== null);
    expect(node.killed || node.signalCode !== null).toBe(true);
  }, 20_000);

  it("whenAuxAppExits resolves when an aux child dies on its own", async () => {
    const exited = (async () => {
      const child = spawnFake(["-e", "setTimeout(() => process.exit(3), 150)"]);
      await waitFor(() => typeof child.pid === "number");
      return whenAuxAppExits();
    })();

    await expect(exited).resolves.toBeUndefined();
  }, 20_000);
});

describe("assemblerCargoTargetDir", () => {
  it("shares one build directory across worktrees by default", () => {
    expect(assemblerCargoTargetDir({})).toMatch(
      /\.cache\/carbon-cargo-target$/
    );
  });

  it("keeps a CARGO_TARGET_DIR the developer set", () => {
    expect(assemblerCargoTargetDir({ CARGO_TARGET_DIR: "/tmp/mine" })).toBe(
      "/tmp/mine"
    );
  });
});

describe("cargoBinary", () => {
  it("finds cargo in rustup's home when PATH lacks it", () => {
    const home = mkdtempSync(join(tmpdir(), "cargo-home-"));
    mkdirSync(join(home, "bin"));
    writeFileSync(join(home, "bin", "cargo"), "");
    expect(cargoBinary({ PATH: "", CARGO_HOME: home })).toBe(
      join(home, "bin", "cargo")
    );
  });

  it("is null when Rust is not installed", () => {
    const home = mkdtempSync(join(tmpdir(), "cargo-home-"));
    expect(cargoBinary({ PATH: "", CARGO_HOME: home })).toBeNull();
  });
});

describe("missingAssemblerDependencies", () => {
  const occtBuild = join(
    homedir(),
    ".cache/carbon-occt/8.0.0-p1/lib/libTKernel.a"
  );
  // A Debian/Ubuntu machine after the README's Linux steps.
  const ubuntu = [
    "/cargo/bin/cargo",
    "/usr/bin/c++",
    "/usr/include/fcl",
    "/usr/include/draco",
    "/usr/lib/x86_64-linux-gnu/libopenblas.so",
    "/usr/bin/pkg-config",
    "/usr/lib/x86_64-linux-gnu/pkgconfig/openssl.pc",
    occtBuild
  ];
  const machine = ({
    files = ubuntu,
    ...overrides
  }: Partial<MachineProbe> & { files?: string[] } = {}): MachineProbe => ({
    env: { PATH: "/usr/bin", CARGO_HOME: "/cargo" },
    platform: "linux",
    arch: "x64",
    exists: (path) => files.includes(path),
    ...overrides
  });

  it("finds a Debian/Ubuntu install in /usr and the multiarch library directory", () => {
    expect(missingAssemblerDependencies(machine())).toEqual([]);
  });

  it("lists every missing dependency, not only the first", () => {
    expect(missingAssemblerDependencies(machine({ files: [] }))).toEqual([
      "rust",
      "compiler",
      "fcl",
      "draco",
      "openblas",
      "openssl",
      "occt"
    ]);
  });

  it("looks for Homebrew kegs on Apple silicon, where the build scripts do", () => {
    const homebrew = [
      "/cargo/bin/cargo",
      "/opt/homebrew/opt/fcl/include/fcl",
      "/opt/homebrew/opt/draco/include/draco",
      "/opt/homebrew/opt/openblas/lib/libopenblas.dylib",
      occtBuild
    ];
    const mac = { platform: "darwin" as const, arch: "arm64" };
    expect(
      missingAssemblerDependencies(machine({ ...mac, files: homebrew }))
    ).toEqual([]);
    // openblas-src searches only the keg on macOS, so a copy elsewhere does not link.
    expect(
      missingAssemblerDependencies(
        machine({
          ...mac,
          files: [
            ...homebrew.filter((file) => !file.includes("openblas")),
            "/usr/local/lib/libopenblas.dylib"
          ]
        })
      )
    ).toEqual(["openblas"]);
  });

  it("does not count an OCCT cache without its static libraries as built", () => {
    const files = [
      ...ubuntu.filter((file) => file !== occtBuild),
      join(homedir(), ".cache/carbon-occt/8.0.0-p1")
    ];
    expect(missingAssemblerDependencies(machine({ files }))).toEqual(["occt"]);
  });

  it.each([
    {
      how: "a pkg-config file on PKG_CONFIG_PATH",
      env: { PKG_CONFIG_PATH: "/opt/ssl/lib/pkgconfig" },
      file: "/opt/ssl/lib/pkgconfig/openssl.pc"
    },
    {
      how: "OPENSSL_LIB_DIR with OPENSSL_INCLUDE_DIR",
      env: {
        OPENSSL_LIB_DIR: "/opt/ssl/lib",
        OPENSSL_INCLUDE_DIR: "/opt/ssl/include"
      },
      file: "/opt/ssl/include"
    },
    {
      how: "OPENSSL_LIB_DIR with OPENSSL_INCLUDE_DIR over a stale OPENSSL_DIR",
      env: {
        OPENSSL_DIR: "/opt/removed-ssl",
        OPENSSL_LIB_DIR: "/opt/ssl/lib",
        OPENSSL_INCLUDE_DIR: "/opt/ssl/include"
      },
      file: "/opt/ssl/include"
    }
  ])("finds OpenSSL installed elsewhere through $how", ({ env, file }) => {
    const files = [
      ...ubuntu.filter((path) => !path.endsWith("openssl.pc")),
      file
    ];
    expect(
      missingAssemblerDependencies(
        machine({
          env: { PATH: "/usr/bin", CARGO_HOME: "/cargo", ...env },
          files
        })
      )
    ).toEqual([]);
  });

  it("uses the *_PREFIX directories the build scripts honour", () => {
    const files = [
      "/cargo/bin/cargo",
      "/usr/bin/c++",
      "/opt/fcl/include/fcl",
      "/opt/draco/include/draco",
      "/usr/lib64/libopenblas.so",
      "/opt/openssl",
      "/opt/occt"
    ];
    const env = {
      PATH: "/usr/bin",
      CARGO_HOME: "/cargo",
      FCL_PREFIX: "/opt/fcl",
      DRACO_PREFIX: "/opt/draco",
      OPENSSL_DIR: "/opt/openssl",
      OCCT_PREFIX: "/opt/occt"
    };
    expect(missingAssemblerDependencies(machine({ env, files }))).toEqual([]);
  });
});

describe("assemblerMissingPrerequisite", () => {
  it("refuses native Windows even with every library present", () => {
    const windows: MachineProbe = {
      env: {},
      platform: "win32",
      arch: "x64",
      exists: () => true
    };
    expect(assemblerMissingPrerequisite(windows)).not.toBeNull();
  });

  it("asks for only the OCCT build tools that are not on PATH", () => {
    // A Mac with every library from Homebrew and no OCCT build yet.
    const mac = (tools: string[]): MachineProbe => ({
      env: { PATH: "/opt/homebrew/bin", CARGO_HOME: "/cargo" },
      platform: "darwin",
      arch: "arm64",
      exists: (path) =>
        [
          "/cargo/bin/cargo",
          "/opt/homebrew/opt/fcl/include/fcl",
          "/opt/homebrew/opt/draco/include/draco",
          "/opt/homebrew/opt/openblas/lib/libopenblas.dylib",
          ...tools.map((tool) => `/opt/homebrew/bin/${tool}`)
        ].includes(path)
    });
    expect(assemblerMissingPrerequisite(mac(["cmake", "ninja"]))).not.toContain(
      "brew install"
    );
    expect(assemblerMissingPrerequisite(mac(["cmake"]))).toContain(
      "brew install ninja\n"
    );
    expect(assemblerMissingPrerequisite(mac([]))).toContain(
      "brew install cmake ninja\n"
    );
  });
});
