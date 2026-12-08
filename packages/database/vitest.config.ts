// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import base from "@carbon/config/vitest";
import { shareWorkers } from "@carbon/config/vitest-shared";

export default shareWorkers(base, import.meta.dirname);
