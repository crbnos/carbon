// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ReactNode } from "react";
import type { MethodVersion } from "#/services/operations.service";
import { formatMethodVersion, isUnreleasedMethod } from "#/utils/methodVersion";

/** The phone app bar's subtitle: an unreleased version leads, in amber. */
export function withMethodVersion(
  methodVersion: MethodVersion | null,
  subtitle: ReactNode
) {
  if (!methodVersion || !isUnreleasedMethod(methodVersion)) return subtitle;
  return (
    <>
      <span className="font-medium text-amber-600 dark:text-amber-400">
        {formatMethodVersion(methodVersion)}
      </span>
      {" · "}
      {subtitle}
    </>
  );
}
