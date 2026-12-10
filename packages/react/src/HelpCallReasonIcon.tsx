// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type {
  HelpCallColor,
  HelpCallIcon
} from "@carbon/database/help-call-options";
import type { IconType } from "react-icons";
import {
  LuCircleHelp,
  LuCog,
  LuHand,
  LuPackage,
  LuShieldCheck,
  LuTriangleAlert,
  LuUserRound,
  LuWrench
} from "react-icons/lu";
import { cn } from "./utils/cn";

type HelpCallReasonAction = Database["public"]["Enums"]["helpCallReasonAction"];

const ICONS: Record<HelpCallIcon, IconType> = {
  hand: LuHand,
  question: LuCircleHelp,
  supervisor: LuUserRound,
  tool: LuWrench,
  material: LuPackage,
  machine: LuCog,
  quality: LuShieldCheck,
  safety: LuTriangleAlert
};

const DEFAULT_ICONS: Record<HelpCallReasonAction, IconType> = {
  Call: LuHand,
  Material: LuPackage,
  Maintenance: LuCog,
  Quality: LuShieldCheck
};

const COLORS: Record<HelpCallColor, string> = {
  gray: "bg-accent text-accent-foreground",
  blue: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
  green: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  yellow: "bg-yellow-500/15 text-yellow-700 dark:text-yellow-300",
  orange: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
  red: "bg-red-500/15 text-red-700 dark:text-red-300",
  purple: "bg-purple-500/15 text-purple-700 dark:text-purple-300"
};

/** The glyph of a reason tile: its stored icon, else its action's default. */
export function helpCallIcon(
  icon: string | null,
  action: HelpCallReasonAction
): IconType {
  return icon && Object.hasOwn(ICONS, icon)
    ? ICONS[icon as HelpCallIcon]
    : DEFAULT_ICONS[action];
}

/** The tile classes of a reason's colour; an unknown or empty one is gray. */
export function helpCallColor(color: string | null): string {
  return color && Object.hasOwn(COLORS, color)
    ? COLORS[color as HelpCallColor]
    : COLORS.gray;
}

/**
 * A reason's tile: its glyph on its colour, as the MES help sheet shows it.
 * The ERP list and form show the same tile, so a planner sees what an
 * operator taps.
 */
export function HelpCallReasonIcon({
  icon,
  color,
  action = "Call",
  className
}: {
  icon: string | null;
  color: string | null;
  action?: HelpCallReasonAction;
  className?: string;
}) {
  const Icon = helpCallIcon(icon, action);
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-md",
        helpCallColor(color),
        className
      )}
    >
      <Icon className="size-[60%]" />
    </span>
  );
}
