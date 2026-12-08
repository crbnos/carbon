// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Environment } from "vitest/runtime";

/** Sets the variables a test file names in `@vitest-environment-options`,
 *  which come keyed by the environment's name or path. */
export function setVariables(options: Record<string, Record<string, string>>) {
  for (const variables of Object.values(options)) {
    Object.assign(process.env, variables);
  }
}

/**
 * Node, with the environment variables a test file names:
 *
 *   // @vitest-environment-options {"CARBON_EDITION":"enterprise"}
 *
 * They are set before any module loads, so `@carbon/env` reads them. Vitest
 * runs the files that name the same ones in workers of their own.
 */
export default {
  name: "carbon",
  viteEnvironment: "ssr",
  setup(_, options) {
    setVariables(options);
    // The worker ends with it.
    return { teardown() {} };
  }
} satisfies Environment;
