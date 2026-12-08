// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import base from "@carbon/config/vitest";
import { defineConfig, mergeConfig } from "vitest/config";

// Git gives a hook these, and they outrank the working directory: a test's
// `git init` in a temp folder would rewrite this repository's config.
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) {
  delete process.env[name];
}

// The SQL checks read parsed SQL, and the parser loads asynchronously: it is
// loaded once per test file here, so no test has to remember to.
//
// Every file shares workers (`isolate: false`), not `shareWorkers`: the files
// it would isolate only hold `vi.mock` as fixture text, and a config split in
// projects ignores the `--exclude` the `test` script keeps the gate out with.
export default mergeConfig(
  base,
  defineConfig({
    test: { isolate: false, setupFiles: ["./src/sources/sql.setup.ts"] }
  })
);
