// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterEach, describe, expect, it, vi } from "vitest";
import { parseLogLevel, resolveLevel } from "./levels";

describe("parseLogLevel", () => {
  it("accepts every valid level, case-insensitively", () => {
    expect(parseLogLevel("debug", "info")).toBe("debug");
    expect(parseLogLevel("WARNING", "info")).toBe("warning");
    expect(parseLogLevel("  Error ", "info")).toBe("error");
  });

  it("falls back on unknown/empty without throwing", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(parseLogLevel("verbose", "info")).toBe("info");
    expect(warn).toHaveBeenCalledOnce();
    expect(parseLogLevel(undefined, "debug")).toBe("debug");
    expect(parseLogLevel(null, "warning")).toBe("warning");
    warn.mockRestore();
  });
});

describe("resolveLevel", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("defaults by runtime + NODE_ENV", () => {
    vi.stubEnv("LOG_LEVEL", undefined);
    vi.stubEnv("NODE_ENV", "development");
    expect(resolveLevel("server")).toBe("debug");
    expect(resolveLevel("browser")).toBe("debug");

    vi.stubEnv("NODE_ENV", "production");
    expect(resolveLevel("server")).toBe("info");
    expect(resolveLevel("browser")).toBe("warning");
    vi.stubEnv("NODE_ENV", "test");
    expect(resolveLevel("server")).toBe("warning");
    expect(resolveLevel("browser")).toBe("warning");
  });

  it("LOG_LEVEL overrides the default", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("LOG_LEVEL", "trace");
    expect(resolveLevel("server")).toBe("trace");
  });
});
