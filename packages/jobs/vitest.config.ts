// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import base from "@carbon/config/vitest";
import { shareWorkers } from "@carbon/config/vitest-shared";
import { defineConfig, mergeConfig } from "vitest/config";

// A file that needs an environment variable `@carbon/env` reads at load names it
// (`@carbon/config/environment`) and runs isolated, where the module loads afresh.
export default shareWorkers(
  mergeConfig(
    base,
    defineConfig({ test: { environment: "../config/environment.ts" } })
  ),
  import.meta.dirname
);
