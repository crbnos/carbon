// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import base from "@carbon/config/vitest";
import { shareWorkers } from "@carbon/config/vitest-shared";
import { defineConfig, mergeConfig } from "vitest/config";

// Tests that render a real PDF take seconds each, and longer on a loaded CI
// runner, where the 5 s default was not enough.
export default shareWorkers(
  mergeConfig(base, defineConfig({ test: { testTimeout: 30000 } })),
  import.meta.dirname
);
