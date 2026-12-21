// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createContext } from "react";

/** Opens the part card for an item; provided by the line feed board. */
export const OpenPartContext = createContext<((itemId: string) => void) | null>(
  null
);
