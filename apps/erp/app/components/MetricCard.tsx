// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  useViewport
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { createContext, type ReactNode, useContext } from "react";
import { LuArrowUpRight, LuChevronRight } from "react-icons/lu";
import { Link } from "react-router";

// A phone tile with `to` is one link, so what it shows must not be a control
// of its own: a value reads this to drop its interactivity there.
const LinkTileContext = createContext(false);
export const useInLinkTile = () => useContext(LinkTileContext);

type MetricCardProps = {
  title: ReactNode;
  value: ReactNode;
  icon?: ReactNode;
  to?: string;
  linkLabel?: string;
  description?: ReactNode;
  className?: string;
};

const MetricCard = ({
  title,
  value,
  icon,
  to,
  linkLabel,
  description,
  className
}: MetricCardProps) => {
  const { t } = useLingui();
  const { isPhone } = useViewport();
  // Compact: the whole tile is the link, so no View button.
  // The link is then the grid item, so it takes the caller's layout classes.
  const isLinkTile = isPhone && !!to;

  const card = (
    <Card className={cn(!isLinkTile && className, "max-md:h-full")}>
      <CardHeader className="flex-row items-center gap-2">
        {icon && (
          <span className="flex-shrink-0 text-muted-foreground">{icon}</span>
        )}
        {isPhone ? (
          // Phones: two lines, so similar labels stay distinguishable; always two
          // lines tall, so values line up across a row of tiles. A one-line label
          // is centred in that space, level with the icon and chevron. The box
          // sets the title's own font size and leading so `2lh` is two of its lines.
          <div className="flex flex-1 min-w-0 min-h-[2lh] items-center text-[0.8125rem] leading-none">
            <CardTitle className="min-w-0 text-[0.8125rem]">{title}</CardTitle>
          </div>
        ) : (
          <CardTitle className="flex-1 min-w-0 line-clamp-none truncate">
            {title}
          </CardTitle>
        )}
        {to && !isLinkTile && (
          <Button
            aria-label={linkLabel}
            asChild
            variant="secondary"
            size="sm"
            rightIcon={<LuArrowUpRight />}
            className="flex-shrink-0 -my-1"
          >
            <Link to={to}>{t`View`}</Link>
          </Button>
        )}
        {/* The View button's place on a link tile: the whole tile opens. */}
        {isLinkTile && (
          <LuChevronRight className="size-4 shrink-0 text-muted-foreground" />
        )}
      </CardHeader>
      <CardContent>
        {/* Never cut off, as a truncated figure reads as a different number:
            one too wide for its tile scrolls instead. */}
        <h3 className="min-w-0 overflow-x-auto text-4xl font-medium tracking-tighter tabular-nums whitespace-nowrap max-md:text-[1.625rem] max-md:font-semibold max-md:tracking-tight">
          <LinkTileContext.Provider value={isLinkTile}>
            {value}
          </LinkTileContext.Provider>
        </h3>
        {description && (
          <span className="text-xs text-muted-foreground">{description}</span>
        )}
      </CardContent>
    </Card>
  );

  if (isLinkTile && to) {
    return (
      <Link
        to={to}
        className={cn(
          "block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          className
        )}
      >
        {card}
      </Link>
    );
  }

  return card;
};

export default MetricCard;
