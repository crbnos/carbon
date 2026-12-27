// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ReactNode } from "react";
import { LuCornerDownLeft, LuRedo2, LuRotateCcw } from "react-icons/lu";
import type { CorrectionValues } from "./state/model";

/** The icon of where a unit goes once a correction is done. */
export const RETURN_ICON: Record<CorrectionValues["returnTo"], ReactNode> = {
  "Re-inspect": <LuRotateCcw aria-hidden className="size-3.5 shrink-0" />,
  Continue: <LuRedo2 aria-hidden className="size-3.5 shrink-0" />,
  "Earlier Operation": (
    <LuCornerDownLeft aria-hidden className="size-3.5 shrink-0" />
  )
};
