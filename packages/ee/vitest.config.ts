// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import base from "@carbon/config/vitest";
import { shareWorkers } from "@carbon/config/vitest-shared";
import { defineConfig, mergeConfig } from "vitest/config";

// Commercial features are off in the community edition, which an unset
// CARBON_EDITION reads as when `@carbon/env` loads. A file that tests one
// turned on names the edition (`@carbon/config/environment`), and so runs in
// the isolated project, where `@carbon/env` loads afresh.
export default shareWorkers(
  mergeConfig(
    base,
    defineConfig({ test: { environment: "../config/environment.ts" } })
  ),
  import.meta.dirname
);
