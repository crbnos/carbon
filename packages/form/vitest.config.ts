// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import config from "@carbon/config/vitest";
import { lingui } from "@lingui/vite-plugin";
import { mergeConfig } from "vitest/config";

// Compiles the Lingui macros of the components under test, as the apps do.
export default mergeConfig(config, {
  plugins: [lingui({ macroTransform: true })]
});
