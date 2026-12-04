// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter } from "node:path";
import { cancel, log } from "@clack/prompts";
import { execaSync } from "execa";
import { join } from "pathe";
import pc from "picocolors";
import { cargoBinary } from "./apps.js";

/** Where the one-time OCCT build lives: per machine, shared by every worktree. */
function occtPrefix(env: NodeJS.ProcessEnv = process.env): string {
  return (
    env.OCCT_PREFIX || join(homedir(), ".cache", "carbon-occt", "8.0.0-p1")
  );
}

export type AssemblerDependency =
  | "rust"
  | "compiler"
  | "fcl"
  | "draco"
  | "openblas"
  | "pkgconfig"
  | "openssl"
  | "occt";

/**
 * A dependency the build lacks. `problem` is set when something is installed
 * but cannot be used: Rust older than the lock file needs, or an override
 * variable that points nowhere. Installing the package does not fix those.
 */
export type MissingDependency = {
  id: AssemblerDependency;
  problem?: string;
  /** The override variable behind `problem`, e.g. `FCL_PREFIX`. */
  override?: string;
};

export type MachineProbe = {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  arch: string;
  exists: (path: string) => boolean;
  /** `cargo --version` of that binary, or null when it does not answer. */
  cargoVersion: (cargo: string) => string | null;
};

const thisMachine = (): MachineProbe => ({
  env: process.env,
  platform: process.platform,
  arch: process.arch,
  exists: existsSync,
  cargoVersion: (cargo) => {
    const r = execaSync(cargo, ["--version"], {
      reject: false,
      stdin: "ignore",
      timeout: 10_000
    });
    return r.exitCode === 0 ? String(r.stdout) : null;
  }
});

/**
 * The oldest Rust the locked crates build with. An older cargo passes "is Rust
 * installed" and then fails in `cargo run` on the lock file, with an error
 * that never mentions Rust's version.
 */
const MIN_RUST = { major: 1, minor: 88 };

function rustTooOld(versionOutput: string | null): string | null {
  const match = versionOutput?.match(/^cargo (\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  const old =
    major < MIN_RUST.major ||
    (major === MIN_RUST.major && minor < MIN_RUST.minor);
  return old ? `${match[1]}.${match[2]}.${match[3]}` : null;
}

function homebrewOpt(machine: MachineProbe, formula: string): string {
  return machine.arch === "arm64"
    ? `/opt/homebrew/opt/${formula}`
    : `/usr/local/opt/${formula}`;
}

/**
 * The headers a bridge crate's build.rs compiles against: `<KEY>_PREFIX`, else
 * Homebrew's `opt` layout on macOS, else `/usr`. A set override that lacks
 * them is reported against the variable, since installing the package would
 * not help.
 */
function bridgeHeaders(
  machine: MachineProbe,
  id: "fcl" | "draco",
  envKey: "FCL" | "DRACO"
): MissingDependency | null {
  const override = machine.env[`${envKey}_PREFIX`];
  const prefix =
    override ||
    (machine.platform === "darwin" ? homebrewOpt(machine, id) : "/usr");
  if (machine.exists(join(prefix, "include", id))) return null;
  return override
    ? {
        id,
        problem: `${envKey}_PREFIX=${override} has no include/${id}`,
        override: `${envKey}_PREFIX`
      }
    : { id };
}

// The linker's and pkg-config's default library directories, multiarch included.
const LINUX_LIB_DIRS = [
  "/usr/lib",
  "/usr/lib64",
  "/usr/local/lib",
  "/usr/lib/x86_64-linux-gnu",
  "/usr/lib/aarch64-linux-gnu"
];

/**
 * The planner links `-lopenblas` (`ndarray-linalg`'s `openblas-system`). On
 * macOS openblas-src adds only Homebrew's keg to the search path; elsewhere the
 * linker searches its default directories.
 */
function openblasInstalled(machine: MachineProbe): boolean {
  const dirs =
    machine.platform === "darwin"
      ? [join(homebrewOpt(machine, "openblas"), "lib")]
      : LINUX_LIB_DIRS;
  return dirs.some((dir) =>
    ["libopenblas.dylib", "libopenblas.so", "libopenblas.a"].some((file) =>
      machine.exists(join(dir, file))
    )
  );
}

function onPath(machine: MachineProbe, command: string): boolean {
  return (machine.env.PATH ?? "")
    .split(delimiter)
    .some((dir) => dir && machine.exists(join(dir, command)));
}

/**
 * openblas-src's build-dependency openblas-build fetches over native-tls, which
 * is `openssl-sys` everywhere but macOS. Off macOS that crate finds OpenSSL
 * through `OPENSSL_LIB_DIR` with `OPENSSL_INCLUDE_DIR`, else `OPENSSL_DIR`,
 * else pkg-config, in that order (its `build/find_normal.rs`). pkg-config is
 * needed only on that last route.
 */
function missingOpenssl(machine: MachineProbe): MissingDependency[] {
  const { env, exists } = machine;
  if (machine.platform === "darwin") return [];
  const override =
    env.OPENSSL_LIB_DIR && env.OPENSSL_INCLUDE_DIR
      ? "OPENSSL_INCLUDE_DIR"
      : env.OPENSSL_DIR
        ? "OPENSSL_DIR"
        : null;
  if (override) {
    const dir = env[override] as string;
    return exists(dir)
      ? []
      : [
          {
            id: "openssl",
            problem: `${override}=${dir} does not exist`,
            override
          }
        ];
  }
  const pkgConfigDirs = [
    ...(env.PKG_CONFIG_PATH ?? "").split(delimiter).filter(Boolean),
    ...LINUX_LIB_DIRS.map((dir) => join(dir, "pkgconfig"))
  ];
  return [
    ...(onPath(machine, "pkg-config") ? [] : [{ id: "pkgconfig" as const }]),
    ...(pkgConfigDirs.some((dir) => exists(join(dir, "openssl.pc")))
      ? []
      : [{ id: "openssl" as const }])
  ];
}

/**
 * Every native dependency the assembler's build still lacks on this machine,
 * all at once, so one install round covers them. OCCT counts as built where
 * occt-bridge's build.rs would use it: `OCCT_PREFIX`, else the cache holding
 * `lib/libTKernel.a`. On macOS the C++ compiler comes with Homebrew's
 * Command Line Tools, so only other platforms check for it.
 */
export function missingAssemblerDependencies(
  machine: MachineProbe = thisMachine()
): MissingDependency[] {
  const { env, exists } = machine;
  const missing: MissingDependency[] = [];

  const cargo = cargoBinary(env, exists);
  const oldRust = cargo ? rustTooOld(machine.cargoVersion(cargo)) : null;
  if (!cargo) missing.push({ id: "rust" });
  else if (oldRust) {
    missing.push({ id: "rust", problem: `found ${oldRust} at ${cargo}` });
  }

  if (machine.platform !== "darwin" && !env.CXX && !onPath(machine, "c++")) {
    missing.push({ id: "compiler" });
  }
  for (const found of [
    bridgeHeaders(machine, "fcl", "FCL"),
    bridgeHeaders(machine, "draco", "DRACO")
  ]) {
    if (found) missing.push(found);
  }
  if (!openblasInstalled(machine)) missing.push({ id: "openblas" });
  missing.push(...missingOpenssl(machine));

  if (env.OCCT_PREFIX) {
    if (!exists(env.OCCT_PREFIX)) {
      missing.push({
        id: "occt",
        problem: `OCCT_PREFIX=${env.OCCT_PREFIX} does not exist`,
        override: "OCCT_PREFIX"
      });
    }
  } else if (!exists(join(occtPrefix(env), "lib", "libTKernel.a"))) {
    missing.push({ id: "occt" });
  }
  return missing;
}

const PURPOSE: Record<AssemblerDependency, string> = {
  rust: "compiles the assembler service",
  compiler: "compiles the native libraries",
  fcl: "collision checks for motion planning",
  draco: "3D model compression",
  openblas: "linear algebra for motion planning",
  pkgconfig: "needed by the Rust build on Linux",
  openssl: "needed by the Rust build on Linux",
  occt: "CAD kernel"
};

const NAME: Record<AssemblerDependency, string> = {
  rust: "Rust",
  compiler: "C++ compiler",
  fcl: "FCL",
  draco: "Draco",
  openblas: "OpenBLAS",
  pkgconfig: "pkg-config",
  openssl: "OpenSSL headers (libssl-dev)",
  occt: "OCCT"
};

const HOMEBREW_PACKAGES: Partial<Record<AssemblerDependency, string>> = {
  fcl: "fcl",
  draco: "draco",
  openblas: "openblas"
};

const APT_PACKAGES: Partial<Record<AssemblerDependency, string>> = {
  compiler: "build-essential",
  fcl: "libfcl-dev",
  draco: "libdraco-dev",
  openblas: "libopenblas-dev",
  pkgconfig: "pkg-config",
  openssl: "libssl-dev"
};

const RUSTUP = "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh";

function missingOcctBuildTools(machine: MachineProbe): string[] {
  const macOS = machine.platform === "darwin";
  return [
    ...(onPath(machine, "cmake") ? [] : ["cmake"]),
    ...(onPath(machine, "ninja") ? [] : [macOS ? "ninja" : "ninja-build"])
  ];
}

function withTilde(path: string): string {
  const home = homedir();
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/**
 * What `crbn up` prints when the assembler cannot build: a headline and one
 * row per missing item, the commands to run, notes on them, and a closing
 * line. Commands stay bare so a triple-click copies a runnable line.
 */
export type AssemblerSetup = {
  headline: string;
  rows: Array<[name: string, detail: string]>;
  /** Lines under the rows, inside the same block. */
  detail: string[];
  intro: string | null;
  commands: string[];
  notes: string[];
  closing: string;
  /** The one-line warning when `crbn up --all` leaves the assembler out. */
  skipped: string;
};

const STOPPED = "crbn up stopped before starting the stack.";

/**
 * What the assembler still needs on this machine, or null when nothing is
 * missing. `crbn up` checks it before booting anything, because
 * `cargo run --release` would otherwise fail minutes in on a missing tool,
 * header or library. It never installs or builds them itself.
 */
export function assemblerMissingPrerequisite(
  machine: MachineProbe = thisMachine()
): AssemblerSetup | null {
  if (machine.platform === "win32") {
    return {
      headline: `Assembler doesn't build on native Windows. ${STOPPED}`,
      rows: [],
      detail: [
        'Run crbn inside WSL2 and follow the Linux steps in the README section "Optional: the assembler geometry service".'
      ],
      intro: null,
      commands: [],
      notes: [],
      closing: "Or untick Assembler to start without it.",
      skipped:
        "Assembler skipped: it doesn't build on native Windows. Run crbn inside WSL2 for it."
    };
  }
  const missing = missingAssemblerDependencies(machine);
  if (missing.length === 0) return null;

  const macOS = machine.platform === "darwin";
  const has = (id: AssemblerDependency) => missing.find((d) => d.id === id);
  const rust = has("rust");
  const cargo = cargoBinary(machine.env, machine.exists);
  // An old toolchain rustup itself installed needs an update, not a second
  // install or a removal.
  const rustupCargo =
    cargo ===
    join(machine.env.CARGO_HOME || join(homedir(), ".cargo"), "bin", "cargo");
  const occt = has("occt");
  const occtTools = occt ? missingOcctBuildTools(machine) : [];
  const packageOf = macOS ? HOMEBREW_PACKAGES : APT_PACKAGES;
  const packages = [
    ...missing
      .filter((d) => !d.problem)
      .map((d) => packageOf[d.id])
      .filter((name): name is string => Boolean(name)),
    ...occtTools
  ];
  const needsHomebrew =
    macOS && packages.length > 0 && !onPath(machine, "brew");

  const rows: AssemblerSetup["rows"] = needsHomebrew
    ? [["Homebrew", "installs the libraries below: https://brew.sh"]]
    : [];
  const sslPair =
    has("pkgconfig") && has("openssl") && !has("openssl")?.problem;
  for (const d of missing) {
    if (d.id === "openssl" && sslPair) continue;
    if (d.id === "pkgconfig" && sslPair) {
      rows.push(["pkg-config, OpenSSL headers", PURPOSE.pkgconfig]);
    } else if (d.id === "rust" && d.problem) {
      rows.push([`Rust ${MIN_RUST.major}.${MIN_RUST.minor}+`, d.problem]);
    } else if (d.id === "occt") {
      rows.push([
        NAME.occt,
        d.problem
          ? `${PURPOSE.occt}; ${d.problem}`
          : `${PURPOSE.occt}, built from source; not found in ${withTilde(occtPrefix(machine.env))}`
      ]);
    } else {
      rows.push([
        NAME[d.id],
        d.problem ? `${PURPOSE[d.id]}; ${d.problem}` : PURPOSE[d.id]
      ]);
    }
  }

  const commands = [
    ...(packages.length
      ? [
          macOS
            ? `brew install ${packages.join(" ")}`
            : `sudo apt install ${packages.join(" ")}`
        ]
      : []),
    ...(rust?.problem && rustupCargo
      ? ["rustup update stable"]
      : [
          ...(rust ? [RUSTUP] : []),
          ...(rust?.problem ? ["source ~/.cargo/env"] : [])
        ]),
    ...(occt
      ? [
          occt.override
            ? `apps/assembler/scripts/build-occt.sh ${machine.env.OCCT_PREFIX}`
            : "apps/assembler/scripts/build-occt.sh"
        ]
      : [])
  ];

  const only = missing.length === 1 && !needsHomebrew ? missing[0] : null;
  const intro =
    commands.length === 0
      ? null
      : only?.id === "rust" && only.problem
        ? rustupCargo
          ? "Update Rust:"
          : "Install current Rust with rustup:"
        : only?.id === "occt" && only.override && occtTools.length === 0
          ? "Build it there, from the repo root:"
          : commands.length === 1
            ? "Run from the repo root:"
            : "Run from the repo root, in this order:";

  const tools = occtTools.join(" and ");
  const occtNote = !occt
    ? []
    : occt.override
      ? [
          ...(tools
            ? [
                `${tools} ${occtTools.length > 1 ? "are" : "is"} for build-occt.sh.`
              ]
            : []),
          `Or unset OCCT_PREFIX to use the shared build in ${withTilde(occtPrefix({}))}.`
        ]
      : [
          tools
            ? `${tools} ${occtTools.length > 1 ? "are" : "is"} for build-occt.sh, which takes 15-30 min once per machine; every worktree shares it.`
            : "Takes 15-30 min once per machine; every worktree shares it."
        ];
  const rustNotes = !rust
    ? []
    : rust.problem
      ? rustupCargo
        ? []
        : [
            macOS
              ? `Or remove the Rust at ${cargo} so ~/.cargo/bin wins.`
              : "Or remove the distro's Rust (sudo apt remove cargo rustc) so ~/.cargo/bin wins."
          ]
      : macOS
        ? [
            "rustup asks one question: press Enter for the default. crbn finds it in ~/.cargo/bin without a new shell."
          ]
        : [
            `Use rustup, not apt's cargo: the assembler needs Rust ${MIN_RUST.major}.${MIN_RUST.minor} or newer and Ubuntu 24.04 ships 1.75.`
          ];
  const fixes = missing
    .filter((d) => d.override && d.id !== "occt")
    .map((d) =>
      d.id === "openssl"
        ? `Point ${d.override} at an OpenSSL install, or unset it to find libssl-dev through pkg-config`
        : `Point ${d.override} at the install that has include/${d.id}, or unset it to use ${macOS ? `Homebrew's ${d.id}` : `${APT_PACKAGES[d.id]} in /usr`}`
    );
  const notes = macOS
    ? [...occtNote, ...rustNotes]
    : [
        ...(packages.length
          ? [
              "Not Debian or Ubuntu: install the same packages with your package manager."
            ]
          : []),
        ...(rust && !rust.problem ? rustNotes : []),
        ...occtNote,
        ...(rust?.problem ? rustNotes : [])
      ];

  const closing =
    commands.length === 0
      ? fixes.length === 1
        ? `${fixes[0]}, then run crbn up again.`
        : `${fixes.join(". ")}. Then run crbn up again.`
      : "Then run crbn up and pick Assembler again, or untick Assembler to start without it.";
  return {
    headline: `Assembler can't build: ${rows.length} missing. ${STOPPED}`,
    rows,
    detail: [],
    intro,
    commands,
    notes: commands.length
      ? [...notes, ...fixes.map((fix) => `${fix}.`)]
      : notes,
    closing,
    skipped: `Assembler skipped: ${rows.map(([name]) => name).join(", ")} missing. Run crbn up without --all and pick Assembler for the install steps.`
  };
}

/** Prints the setup through clack, the way `crbn up` ends a refused run. */
export function printAssemblerSetup(setup: AssemblerSetup): void {
  const width = Math.max(0, ...setup.rows.map(([name]) => name.length));
  log.error(
    [
      setup.headline,
      ...setup.rows.map(
        ([name, detail]) => `  ${name.padEnd(width)}  ${detail}`
      ),
      ...setup.detail
    ].join("\n")
  );
  if (setup.intro) {
    log.step(setup.intro);
    process.stdout.write(`\n${setup.commands.join("\n")}\n\n`);
  } else if (setup.rows.length) {
    process.stdout.write(`${pc.gray("│")}\n`);
  }
  for (const note of setup.notes) {
    process.stdout.write(`${pc.gray("│")}  ${note}\n`);
  }
  cancel(setup.closing);
}
