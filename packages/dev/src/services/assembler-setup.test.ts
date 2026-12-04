// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { homedir } from "node:os";
import { join } from "pathe";
import { describe, expect, it } from "vitest";
import {
  assemblerMissingPrerequisite,
  type MachineProbe,
  missingAssemblerDependencies
} from "./assembler-setup.js";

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
    cargoVersion: () => "cargo 1.90.0 (840b83a10 2025-07-30)",
    ...overrides
  });
  const ids = (probe: MachineProbe) =>
    missingAssemblerDependencies(probe).map((d) => d.id);

  it("finds a Debian/Ubuntu install in /usr and the multiarch library directory", () => {
    expect(missingAssemblerDependencies(machine())).toEqual([]);
  });

  it("lists every missing dependency, not only the first", () => {
    expect(ids(machine({ files: [] }))).toEqual([
      "rust",
      "compiler",
      "fcl",
      "draco",
      "openblas",
      "pkgconfig",
      "openssl",
      "occt"
    ]);
  });

  it("tells a missing pkg-config from missing OpenSSL headers", () => {
    const without = (end: string) =>
      machine({ files: ubuntu.filter((file) => !file.endsWith(end)) });
    expect(ids(without("pkg-config"))).toEqual(["pkgconfig"]);
    expect(ids(without("openssl.pc"))).toEqual(["openssl"]);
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
    expect(ids(machine({ ...mac, files: homebrew }))).toEqual([]);
    // openblas-src searches only the keg on macOS, so a copy elsewhere does not link.
    expect(
      ids(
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
    expect(ids(machine({ files }))).toEqual(["occt"]);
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

  it("blames an override that points nowhere, not the package", () => {
    const env = {
      PATH: "/usr/bin",
      CARGO_HOME: "/cargo",
      FCL_PREFIX: "/opt/fcl",
      OCCT_PREFIX: "/opt/occt"
    };
    expect(missingAssemblerDependencies(machine({ env }))).toEqual([
      {
        id: "fcl",
        problem: "FCL_PREFIX=/opt/fcl has no include/fcl",
        override: "FCL_PREFIX"
      },
      {
        id: "occt",
        problem: "OCCT_PREFIX=/opt/occt does not exist",
        override: "OCCT_PREFIX"
      }
    ]);
  });

  it("refuses Rust older than the lock file needs, and names where it is", () => {
    const rust = (version: string | null) =>
      missingAssemblerDependencies(machine({ cargoVersion: () => version }));
    expect(rust("cargo 1.75.0")).toEqual([
      { id: "rust", problem: "found 1.75.0 at /cargo/bin/cargo" }
    ]);
    expect(rust("cargo 1.88.0 (873a06493 2025-05-10)")).toEqual([]);
    expect(rust("cargo 2.0.0")).toEqual([]);
    // A cargo that does not answer is not blocked here; cargo run says why.
    expect(rust(null)).toEqual([]);
  });
});

describe("assemblerMissingPrerequisite", () => {
  const occtCache = join(homedir(), ".cache/carbon-occt/8.0.0-p1");
  const mac = (
    files: string[],
    env: NodeJS.ProcessEnv = {},
    cargoVersion = "cargo 1.90.0"
  ): MachineProbe => ({
    env: { PATH: "/opt/homebrew/bin", CARGO_HOME: "/cargo", ...env },
    platform: "darwin",
    arch: "arm64",
    exists: (path) => files.includes(path),
    cargoVersion: () => cargoVersion
  });
  const homebrewTools = ["brew", "cmake", "ninja"].map(
    (tool) => `/opt/homebrew/bin/${tool}`
  );
  const libraries = [
    "/opt/homebrew/opt/fcl/include/fcl",
    "/opt/homebrew/opt/draco/include/draco",
    "/opt/homebrew/opt/openblas/lib/libopenblas.dylib"
  ];
  const rustup =
    "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh";

  it("refuses native Windows even with every library present", () => {
    const windows: MachineProbe = {
      env: {},
      platform: "win32",
      arch: "x64",
      exists: () => true,
      cargoVersion: () => "cargo 1.90.0"
    };
    expect(assemblerMissingPrerequisite(windows)?.headline).toBe(
      "Assembler doesn't build on native Windows. crbn up stopped before starting the stack."
    );
  });

  it("counts every missing item in the headline and lists the commands in run order", () => {
    const setup = assemblerMissingPrerequisite(mac(["/opt/homebrew/bin/brew"]));
    expect(setup?.headline).toBe(
      "Assembler can't build: 5 missing. crbn up stopped before starting the stack."
    );
    expect(setup?.rows.map(([name]) => name)).toEqual([
      "Rust",
      "FCL",
      "Draco",
      "OpenBLAS",
      "OCCT"
    ]);
    expect(setup?.rows.at(-1)?.[1]).toBe(
      "CAD kernel, built from source; not found in ~/.cache/carbon-occt/8.0.0-p1"
    );
    expect(setup?.commands).toEqual([
      "brew install fcl draco openblas cmake ninja",
      rustup,
      "apps/assembler/scripts/build-occt.sh"
    ]);
    expect(setup?.intro).toBe("Run from the repo root, in this order:");
  });

  it("puts one apt line first on Linux and pairs pkg-config with the OpenSSL headers", () => {
    const setup = assemblerMissingPrerequisite({
      env: { PATH: "/usr/bin", CARGO_HOME: "/cargo" },
      platform: "linux",
      arch: "x64",
      exists: () => false,
      cargoVersion: () => null
    });
    expect(setup?.rows.map(([name]) => name)).toEqual([
      "Rust",
      "C++ compiler",
      "FCL",
      "Draco",
      "OpenBLAS",
      "pkg-config, OpenSSL headers",
      "OCCT"
    ]);
    expect(setup?.commands[0]).toBe(
      "sudo apt install build-essential libfcl-dev libdraco-dev libopenblas-dev pkg-config libssl-dev cmake ninja-build"
    );
    expect(setup?.notes[1]).toContain("Rust 1.88 or newer");
  });

  it("asks for only the OCCT build tools that are not on PATH", () => {
    const occtOnly = (tools: string[]) =>
      assemblerMissingPrerequisite(
        mac([
          "/cargo/bin/cargo",
          ...libraries,
          "/opt/homebrew/bin/brew",
          ...tools.map((tool) => `/opt/homebrew/bin/${tool}`)
        ])
      );
    expect(occtOnly(["cmake", "ninja"])?.commands).toEqual([
      "apps/assembler/scripts/build-occt.sh"
    ]);
    expect(occtOnly(["cmake", "ninja"])?.notes).toEqual([
      "Takes 15-30 min once per machine; every worktree shares it."
    ]);
    expect(occtOnly(["cmake"])?.commands[0]).toBe("brew install ninja");
    expect(occtOnly([])?.commands[0]).toBe("brew install cmake ninja");
  });

  it("builds OCCT at OCCT_PREFIX, since build-occt.sh would install elsewhere", () => {
    const setup = assemblerMissingPrerequisite(
      mac(["/cargo/bin/cargo", ...libraries, ...homebrewTools], {
        OCCT_PREFIX: "/opt/occt"
      })
    );
    expect(setup?.rows).toEqual([
      ["OCCT", "CAD kernel; OCCT_PREFIX=/opt/occt does not exist"]
    ]);
    expect(setup?.intro).toBe("Build it there, from the repo root:");
    expect(setup?.commands).toEqual([
      "apps/assembler/scripts/build-occt.sh /opt/occt"
    ]);
    expect(setup?.notes).toEqual([
      "Or unset OCCT_PREFIX to use the shared build in ~/.cache/carbon-occt/8.0.0-p1."
    ]);
  });

  it("sends a wrong FCL_PREFIX back to the variable, not to brew install", () => {
    const setup = assemblerMissingPrerequisite(
      mac(
        [
          "/cargo/bin/cargo",
          ...libraries,
          ...homebrewTools,
          `${occtCache}/lib/libTKernel.a`
        ],
        { FCL_PREFIX: "/opt/fcl" }
      )
    );
    expect(setup?.commands).toEqual([]);
    expect(setup?.closing).toBe(
      "Point FCL_PREFIX at the install that has include/fcl, or unset it to use Homebrew's fcl, then run crbn up again."
    );
  });

  it("names what crbn up --all leaves out", () => {
    const setup = assemblerMissingPrerequisite(
      mac([...libraries, ...homebrewTools])
    );
    expect(setup?.skipped).toBe(
      "Assembler skipped: Rust, OCCT missing. Run crbn up without --all and pick Assembler for the install steps."
    );
  });

  it("asks for current Rust when an older cargo comes first on PATH", () => {
    const setup = assemblerMissingPrerequisite({
      env: { PATH: "/usr/bin", CARGO_HOME: "/cargo" },
      platform: "linux",
      arch: "x64",
      exists: (path) =>
        [
          "/usr/bin/cargo",
          "/usr/bin/c++",
          "/usr/include/fcl",
          "/usr/include/draco",
          "/usr/lib/libopenblas.so",
          "/usr/bin/pkg-config",
          "/usr/lib/pkgconfig/openssl.pc",
          `${occtCache}/lib/libTKernel.a`
        ].includes(path),
      cargoVersion: () => "cargo 1.75.0"
    });
    expect(setup?.rows).toEqual([
      ["Rust 1.88+", "found 1.75.0 at /usr/bin/cargo"]
    ]);
    expect(setup?.intro).toBe("Install current Rust with rustup:");
    expect(setup?.commands).toEqual([rustup, "source ~/.cargo/env"]);
    expect(setup?.notes).toEqual([
      "Or remove the distro's Rust (sudo apt remove cargo rustc) so ~/.cargo/bin wins."
    ]);
  });

  it("updates an old toolchain rustup installed instead of installing rustup again", () => {
    const setup = assemblerMissingPrerequisite(
      mac(
        [
          "/cargo/bin/cargo",
          ...libraries,
          ...homebrewTools,
          `${occtCache}/lib/libTKernel.a`
        ],
        {},
        "cargo 1.80.0"
      )
    );
    expect(setup?.intro).toBe("Update Rust:");
    expect(setup?.commands).toEqual(["rustup update stable"]);
    expect(setup?.notes).toEqual([]);
  });

  it("lists Homebrew first only when a brew command is printed and brew is not on PATH", () => {
    const noBrew = assemblerMissingPrerequisite(
      mac(["/cargo/bin/cargo", `${occtCache}/lib/libTKernel.a`])
    );
    expect(noBrew?.rows[0]).toEqual([
      "Homebrew",
      "installs the libraries below: https://brew.sh"
    ]);
    expect(noBrew?.headline).toContain("4 missing");
    const rustOnly = assemblerMissingPrerequisite(
      mac([...libraries, `${occtCache}/lib/libTKernel.a`])
    );
    expect(rustOnly?.rows.map(([name]) => name)).toEqual(["Rust"]);
  });
});
