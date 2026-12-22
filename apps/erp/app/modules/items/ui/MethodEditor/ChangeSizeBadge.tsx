// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  type BadgeProps,
  cn,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { MethodChangeSize } from "~/modules/items/items.utils";

// A size is not a fault: no red, which Carbon keeps for what failed or stopped.
const VARIANT: Record<MethodChangeSize, BadgeProps["variant"]> = {
  Major: "purple",
  Minor: "blue",
  Patch: "gray"
};

/**
 * How far a method change moves what the floor does (`changeSizeOf`), with
 * the rule in its tooltip. Nothing for an empty change. A first version has
 * nothing to compare with: it says so instead of a size.
 */
export function ChangeSizeBadge({
  size,
  firstVersion = false,
  className
}: {
  size: MethodChangeSize | null | undefined;
  /** No version is Active: the release would be the method's first. */
  firstVersion?: boolean;
  className?: string;
}) {
  const { t } = useLingui();
  if (!size) return null;
  if (firstVersion)
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge
            variant="gray"
            className={cn("shrink-0 cursor-default", className)}
          >
            <Trans>First version</Trans>
          </Badge>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs text-xs">
          <Trans>
            No version is released yet, so there is nothing to compare it with.
          </Trans>
        </TooltipContent>
      </Tooltip>
    );
  const label =
    size === "Major" ? t`Major` : size === "Minor" ? t`Minor` : t`Patch`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant={VARIANT[size]}
          className={cn("shrink-0 cursor-default", className)}
          aria-label={t`${label} change`}
        >
          {label}
        </Badge>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        <ul className="flex flex-col gap-1 text-xs">
          <li>
            <Trans>Patch: only words changed.</Trans>
          </li>
          <li>
            <Trans>Minor: values, settings, parts or tools changed.</Trans>
          </li>
          <li>
            <Trans>
              Major: an operation or step added, removed, moved or turned off.
            </Trans>
          </li>
        </ul>
      </TooltipContent>
    </Tooltip>
  );
}
