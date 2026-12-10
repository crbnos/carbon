// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useRevalidator } from "@carbon/query";
import { Button, cn } from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { LuInbox, LuRefreshCw, LuTriangleAlert } from "react-icons/lu";

type MesEmptyStateProps = {
  title: ReactNode;
  /**
   * The mark from md up: `alert` for a problem (a failed load, no location),
   * `inbox` for a list with nothing in it. Phones always show the inbox.
   */
  icon?: "alert" | "inbox";
  action?: ReactNode;
  /** The page's container classes (height, padding). */
  className?: string;
};

/**
 * An empty list. From md up: today's dark round icon and mono caption.
 * Phones: a muted icon tile and a 17px title.
 */
export function MesEmptyState({
  title,
  icon = "alert",
  action,
  className
}: MesEmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-4 max-md:h-auto max-md:gap-2 max-md:px-6 max-md:py-12 max-md:text-center",
        className
      )}
    >
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-foreground text-background max-md:rounded-xl max-md:bg-muted max-md:text-muted-foreground">
        {icon === "alert" ? (
          <>
            <LuTriangleAlert className="h-6 w-6 max-md:hidden" />
            <LuInbox className="hidden h-6 w-6 max-md:block" />
          </>
        ) : (
          <LuInbox className="h-6 w-6" />
        )}
      </div>
      <span className="text-xs font-mono font-light text-foreground uppercase max-md:mt-2 max-md:font-sans max-md:text-[1.0625rem] max-md:font-semibold max-md:normal-case">
        {title}
      </span>
      {action}
    </div>
  );
}

/**
 * An empty state's action when the page's read failed: loads the page again.
 * Busy and disabled while it loads, so a second press queues nothing.
 */
export function MesRetryButton() {
  const revalidator = useRevalidator();
  const reloading = revalidator.state !== "idle";
  return (
    <Button
      size="lg"
      variant="secondary"
      leftIcon={<LuRefreshCw />}
      isLoading={reloading}
      isDisabled={reloading}
      onClick={() => revalidator.revalidate()}
    >
      <Trans>Try again</Trans>
    </Button>
  );
}
