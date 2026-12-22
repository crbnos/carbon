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

const VARIANT: Record<MethodChangeSize, BadgeProps["variant"]> = {
  Major: "red",
  Minor: "yellow",
  Patch: "gray"
};

/**
 * How far a method change moves what the floor does (`changeSizeOf`), with
 * the rule in its tooltip. Nothing for an empty change.
 */
export function ChangeSizeBadge({
  size,
  className
}: {
  size: MethodChangeSize | null | undefined;
  className?: string;
}) {
  const { t } = useLingui();
  if (!size) return null;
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
