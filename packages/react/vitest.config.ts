// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import base from "@carbon/config/vitest";
import { mergeConfig } from "vitest/config";
import content from "../../docs/content/vitest.config";

// Compile the Lingui macros as @carbon/content's tests do: a component reads
// its messages, and the glossary's, through them.
export default mergeConfig(base, {
  plugins: content.plugins,
  test: { setupFiles: ["./src/test-setup.ts"] }
});
