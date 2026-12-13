// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { mergeConfig, type ViteUserConfig } from "vitest/config";

// A test file that loads modules of its own: it mocks one, resets the module
// cache, replaces a global or variable a module may read as it loads, names
// its own environment, or spies or fakes timers in a way a later file could
// inherit. Sharing a worker, a module another file loaded first would ignore
// the mock, or keep the stub. A file that undoes stubs or mocks counts too:
// a helper it imports made them (`xero-push-test-fixture.ts` stubs `fetch`).
// Fixture text that only looks like one of these isolates its file too:
// slower, never wrong.
const LOADS_OWN_MODULES =
  /\bvi\.(mock|doMock|unmock|resetModules|stubGlobal|stubEnv|unstubAllGlobals|unstubAllEnvs|spyOn|restoreAllMocks|useFakeTimers)\b|@vitest-environment|\bprocess\.env(\.\w+|\[[^\]]+\])\s*=(?!=)|\bdelete\s+process\.env|\b(globalThis|window)\.\w+\s*=(?!=)/;

/**
 * `config`, with its test files split in two projects: "isolated", the files
 * that load modules of their own, each in a fresh worker; and "shared", every
 * other file, sharing workers and loaded modules (`isolate: false`). Inside
 * CI's `pnpm test` a fresh worker costs 750-950ms per file.
 *
 * The split is made when the config loads, from the files under `root` that
 * `config.test.include` matches, so a new test file needs no list. `root` is
 * the package folder (pass `import.meta.dirname`).
 *
 * A config split in projects ignores `vitest run --exclude`: a package whose
 * scripts exclude files on the command line excludes them in its config.
 */
export function shareWorkers(
  config: ViteUserConfig,
  root: string
): ViteUserConfig {
  const include = config.test?.include ?? [];
  const files = include
    .flatMap((pattern) => globSync(pattern, { cwd: root }))
    .filter((file) => !file.split(/[\\/]/).includes("node_modules"));
  const isolated = [...new Set(files)].filter((file) =>
    LOADS_OWN_MODULES.test(readFileSync(join(root, file), "utf8"))
  );
  if (isolated.length === 0) {
    return mergeConfig(config, { test: { isolate: false } });
  }
  // A project that `extends` the root adds its `include` to the root's rather
  // than replacing it, so the root keeps none (as `apps/erp`'s config): with
  // one, both projects would run every file.
  const { include: _, ...test } = config.test ?? {};
  return {
    ...config,
    test: {
      ...test,
      projects: [
        { extends: true, test: { name: "isolated", include: isolated } },
        {
          extends: true,
          test: {
            name: "shared",
            include,
            exclude: [...(test.exclude ?? []), ...isolated],
            isolate: false
          }
        }
      ]
    }
  };
}
