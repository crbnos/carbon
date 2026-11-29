// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { readFileSync } from "node:fs";
import shared from "@carbon/config/vitest";
import { globSync } from "tinyglobby";
import { defineConfig } from "vitest/config";

// Commercial features are off in the community edition, which an unset
// CARBON_EDITION reads as when `@carbon/env` loads. A file that tests one
// turned on says `// @edition enterprise`, as in apps/erp.
const tests = globSync("src/**/*.test.{ts,tsx}", { cwd: import.meta.dirname });
const isEnterprise = (file: string) =>
  /^\/\/ @edition enterprise\b/m.test(
    readFileSync(`${import.meta.dirname}/${file}`, "utf8")
  );

const project = (
  name: string,
  include: string[],
  env: Record<string, string> = {}
) => ({
  ...shared,
  test: { ...shared.test, name, include, env: { ...shared.test?.env, ...env } }
});

export default defineConfig({
  test: {
    passWithNoTests: true,
    projects: [
      project(
        "community",
        tests.filter((file) => !isEnterprise(file))
      ),
      project("enterprise", tests.filter(isEnterprise), {
        CARBON_EDITION: "enterprise"
      })
    ]
  }
});
