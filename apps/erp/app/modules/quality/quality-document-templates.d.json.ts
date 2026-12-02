// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Json } from "@carbon/database";

// Declared, so TypeScript does not infer a type for the file's 1 MB of
// literals.
declare const documents: { name: string; content: Json }[];
export default documents;
