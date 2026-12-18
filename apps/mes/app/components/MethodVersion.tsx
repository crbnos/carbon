// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Where a work screen shows the method version it builds from: an Active
// version is a quiet "v1.2.0" in the header's subtitle; a Draft or Archived
// one is an amber "Draft" or "v1.1.0 Archived" beside the record ID (and
// leading the phone app bar's subtitle), since the operator should notice it.

import { Badge } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import type { MethodVersion } from "#/services/operations.service";
import { formatMethodVersion, isUnreleasedMethod } from "#/utils/methodVersion";

/** The subtitle part for an Active version; null otherwise. */
export function releasedMethodVersion(methodVersion: MethodVersion | null) {
  return methodVersion && !isUnreleasedMethod(methodVersion)
    ? formatMethodVersion(methodVersion)
    : null;
}

/** The header badge for a Draft or Archived version. */
export function MethodVersionBadge({
  methodVersion
}: {
  methodVersion: MethodVersion | null;
}) {
  const { t } = useLingui();
  if (!methodVersion || !isUnreleasedMethod(methodVersion)) return null;
  return (
    <Badge
      variant="yellow"
      className="shrink-0 whitespace-nowrap"
      title={t`Built from a method version that is not released`}
    >
      {formatMethodVersion(methodVersion)}
    </Badge>
  );
}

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
