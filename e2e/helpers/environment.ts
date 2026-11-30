// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Environment } from "vitest/runtime";

/**
 * The database tests' Vitest environment: the process the code under test runs
 * in. A test file says which variables it needs, and they are set before any
 * module loads, so `@carbon/env` reads them:
 *
 *   // @vitest-environment-options {"CARBON_EDITION":"enterprise"}
 *
 * Vitest runs the files that say the same in the same workers, which share
 * loaded modules, and never in a worker with others.
 */
export default {
  name: "carbon",
  viteEnvironment: "ssr",
  setup(_, options: Record<string, Record<string, string>>) {
    // The file's own options come keyed by this environment's path.
    for (const variables of Object.values(options)) {
      Object.assign(process.env, variables);
    }
    // The worker ends with it.
    return { teardown() {} };
  }
} satisfies Environment;
