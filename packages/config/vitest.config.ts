// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { mergeConfig } from "vitest/config";
import base from "./vitest.mts";

// This package's files sit at its root, not under src/.
export default mergeConfig(base, { test: { include: ["*.test.ts"] } });
