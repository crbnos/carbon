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
    <Card className={cn(!isLinkTile && className, "@container max-md:h-full")}>
      <CardHeader className="flex-row items-center gap-2">
        {icon && (
          // A narrow tile gives the icon's room to the title, so a long word fits whole.
          <span className="flex-shrink-0 text-muted-foreground @max-[13rem]:hidden">
            {icon}
          </span>
        )}
        {/* Up to two lines, never cut off, so similar labels ("AR Outstanding",
            "AR Overdue") stay distinguishable beside a View button; always two
            lines tall, so values line up across a row of tiles. A one-line label
            is centred in that space, level with the icon. The box sets the
            title's own font size and leading so `2lh` is two of its lines. */}
        <div className="flex flex-1 min-w-0 min-h-[2lh] items-center text-base leading-none max-md:text-[0.8125rem] @max-[13rem]:text-sm">
          <CardTitle className="min-w-0 break-words hyphens-auto max-md:text-[0.8125rem] @max-[13rem]:text-sm">
            {title}
          </CardTitle>
        </div>
        {to && !isLinkTile && (
          <Button
            aria-label={linkLabel}
            asChild
            variant="secondary"
            size="sm"
            rightIcon={<LuArrowUpRight className="@max-[18rem]:ml-0" />}
            className="flex-shrink-0 -my-1 @max-[18rem]:w-8 @max-[18rem]:justify-center @max-[18rem]:gap-0 @max-[18rem]:px-0"
          >
            {/* A narrow tile keeps the arrow and gives the label's room to the
                title, which must never be cut off. */}
            <Link to={to}>
              <span className="@max-[18rem]:sr-only">{t`View`}</span>
            </Link>
          </Button>
        )}
        {/* The View button's place on a link tile: the whole tile opens. */}
        {isLinkTile && (
          <LuChevronRight className="size-4 shrink-0 text-muted-foreground" />
        )}
      </CardHeader>
      <CardContent>
        {/* Never cut off, as a truncated figure reads as a different number:
            one too wide for its tile scrolls instead. The padding keeps a
            figure's focus ring inside the scroll box, which clips. */}
        <h3 className="-m-1 min-w-0 overflow-x-auto p-1 text-4xl font-medium tracking-tighter tabular-nums whitespace-nowrap max-md:text-[1.625rem] max-md:font-semibold max-md:tracking-tight">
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
