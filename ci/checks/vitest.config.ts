// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import baseConfig from "@carbon/config/vitest";
import { defineConfig, mergeConfig } from "vitest/config";

// Git gives a hook these, and they outrank the working directory: a test's
// `git init` in a temp folder would rewrite this repository's config.
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) {
  delete process.env[name];
}

// The SQL checks read parsed SQL, and the parser loads asynchronously: it is
// loaded once per test file here, so no test has to remember to.
//
// `isolate: false` reuses a worker across test files instead of spawning one
// per file: inside CI's `pnpm test` each spawn costs ~750ms, about 27s over
// the suite, and the time comes out of the conformance gate's budget. The
// tests mock no modules and stub no globals (a `vi.mock` here is fixture
// text), so no file can leak state into the next.
export default mergeConfig(
  baseConfig,
  defineConfig({
    test: { isolate: false, setupFiles: ["./src/sources/sql.setup.ts"] }
  })
);
