// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import baseConfig from "@carbon/config/vitest";
import { defineConfig, mergeConfig } from "vitest/config";

// Tests that render a real PDF take seconds each, and longer on a loaded CI
// runner, where the 5 s default was not enough.
//
// `isolate: false` reuses a worker across test files instead of spawning one
// per file (~950ms each inside CI's `pnpm test`), and each file no longer
// re-imports react-pdf and registers its fonts again. The tests mock no
// modules, stub no globals and use no fake timers, so no file leaks state
// into the next.
export default mergeConfig(
  baseConfig,
  defineConfig({ test: { testTimeout: 30000, isolate: false } })
);
