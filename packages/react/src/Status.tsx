// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ComponentProps, ReactNode } from "react";
import {
  LuCircleAlert,
  LuCircleCheck,
  LuCircleDashed,
  LuCircleSlash,
  LuCircleDot,
  LuClock,
  LuStar
} from "react-icons/lu";
import { Badge } from "./Badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "./Tooltip";
import { cn } from "./utils/cn";
import { reactNodeToString } from "./utils/react";

type StatusProps = ComponentProps<"div"> & {
  color?: "green" | "orange" | "red" | "yellow" | "blue" | "gray" | "purple";
  tooltip?: ReactNode;
  disableTooltip?: boolean;
  /**
   * Show the status as its icon alone, in the status color, with the label
   * in the tooltip. For places that have no width for the pill — a dense table
   * row, a narrow drawer — where the status is context, not the headline. The
   * tooltip is the only place the label is readable, so it is always on.
   */
  iconOnly?: boolean;
};

const getStatusIcon = (color: string) => {
  switch (color) {
    case "green":
      return <LuCircleCheck />;
    case "orange":
      return <LuCircleAlert />;
    case "red":
      return <LuCircleSlash />;
    case "yellow":
      return <LuClock />;
    case "blue":
      // Active, not loading: a static spinner reads as a page still loading.
      return <LuCircleDot />;
    case "purple":
      return <LuStar />;
    case "gray":
    default:
      return <LuCircleDashed />;
  }
};

const Status = ({
  color = "gray",
  children,
  tooltip,
  disableTooltip,
  iconOnly = false,
  className,
  ...props
}: StatusProps) => {
  const badge = (
    <Badge
      variant={color}
      className={cn(
        "inline-flex max-w-full items-center gap-1 [&>svg]:shrink-0",
        iconOnly && "shrink-0 px-1.5",
        className
      )}
      // The icon alone is an image named by the label it hides.
      {...(iconOnly
        ? {
            role: "img",
            "aria-label":
              typeof children === "string"
                ? children
                : reactNodeToString(children) || undefined
          }
        : {})}
      {...props}
    >
      {getStatusIcon(color)}
      {!iconOnly && <span className="min-w-0 truncate">{children}</span>}
    </Badge>
  );

  // A pill that shows its label needs no tooltip repeating it — only one
  // that adds something (`tooltip`) or hides the label (`iconOnly`).
  if (!iconOnly && (disableTooltip || !tooltip)) return badge;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{badge}</TooltipTrigger>
      <TooltipContent>
        <span>{tooltip ?? children}</span>
      </TooltipContent>
    </Tooltip>
  );
};

export { Status };
