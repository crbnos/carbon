// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import shared from "@carbon/config/vitest";
import { defineConfig, mergeConfig } from "vitest/config";

// Commercial features are off in the community edition, which an unset
// CARBON_EDITION reads as when `@carbon/env` loads. A file that tests one
// turned on names the edition (`@carbon/config/environment`).
export default mergeConfig(
  shared,
  defineConfig({ test: { environment: "../config/environment.ts" } })
);
