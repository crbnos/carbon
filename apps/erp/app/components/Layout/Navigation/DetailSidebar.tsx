// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ShortcutInput } from "@carbon/react";
import {
  Button,
  Count,
  cn,
  HStack,
  PrefetchLink,
  pulseNavIcon,
  ShortcutKey,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useShortcutKeyMap,
  useViewport,
  VStack
} from "@carbon/react";
import type { ReactNode } from "react";
import { useMemo } from "react";
import { useNavigate } from "react-router";
import { CompactTabRow } from "~/components/Layout/CompactTabRow";
import { useOptimisticLocation } from "~/hooks";

type DetailSidebarProps = {
  links: {
    name: string;
    to: string;
    icon?: ReactNode;
    count?: number;
    shortcut?: ShortcutInput;
    /** Overrides the default pathname-includes active check. */
    isActive?: (pathname: string) => boolean;
    /** Indents the link under the one above it (a child page). */
    indent?: boolean;
  }[];
};

const DetailSidebar = ({ links }: DetailSidebarProps) => {
  const navigate = useNavigate();
  const location = useOptimisticLocation();
  const isLinkActive = (link: DetailSidebarProps["links"][number]) =>
    link.isActive
      ? link.isActive(location.pathname)
      : location.pathname.includes(link.to);

  useShortcutKeyMap(
    useMemo(
      () =>
        links.flatMap((link) =>
          link.shortcut
            ? [{ shortcut: link.shortcut, action: () => navigate(link.to) }]
            : []
        ),
      [links, navigate]
    )
  );

  // Phones: the same links as a sticky, horizontally scrolling underline
  // tab row, as DetailsTopbar renders outside a record.
  const { isPhone } = useViewport();
  if (isPhone) {
    return (
      <CompactTabRow
        className="sticky top-0 z-10 mb-3 w-full px-0"
        items={links.map((route) => ({
          id: route.name,
          label: route.name,
          to: route.to,
          count: route.count,
          active: isLinkActive(route)
        }))}
      />
    );
  }

  return (
    <VStack
      className="overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent h-full"
      spacing={1}
    >
      {links.map((route) => {
        const isActive = isLinkActive(route);

        return (
          <Tooltip key={route.name}>
            {/* asChild: the link is the trigger, not a link inside a
                button. */}
            <TooltipTrigger asChild>
              <Button
                asChild
                variant={isActive ? "active" : "ghost"}
                aria-current={isActive ? "page" : undefined}
                onClick={(event) => pulseNavIcon(event)}
                className={cn(
                  "w-full justify-start active:scale-100",
                  route.indent && "pl-8"
                )}
              >
                <PrefetchLink
                  to={route.to}
                  className="flex w-full min-w-0 items-center justify-start gap-2"
                >
                  {route.icon}
                  <span className="min-w-0 truncate">{route.name}</span>
                  {route.count !== undefined && (
                    <Count count={route.count} className="ml-auto" />
                  )}
                </PrefetchLink>
              </Button>
            </TooltipTrigger>
            {route.shortcut && (
              <TooltipContent side="right">
                <HStack>
                  <ShortcutKey shortcut={route.shortcut} variant="small" />
                </HStack>
              </TooltipContent>
            )}
          </Tooltip>
        );
      })}
    </VStack>
  );
};

export default DetailSidebar;
