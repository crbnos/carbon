// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

"use client";

import { useRevalidator } from "@carbon/query";
import { Avatar, cn } from "@carbon/react";
import {
  type ComponentPropsWithoutRef,
  forwardRef,
  type ReactNode,
  useState
} from "react";
import { LuChevronDown } from "react-icons/lu";
import type { PinnedInUser } from "#/types";
import { PinInOverlay } from "./PinInOverlay";

/**
 * The pinned-in operator, centred in the page header of every console screen
 * (bottom left on phones), with the console's other controls beside it.
 * Render it in the page card, just before the page.
 */
export function ConsolePill({
  user,
  companyId,
  locationEmployeeIds,
  sessionUserId,
  children
}: {
  user: PinnedInUser;
  companyId: string;
  locationEmployeeIds: string[];
  sessionUserId: string;
  /** Pills shown beside the operator's, such as Help. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const revalidator = useRevalidator();

  const handleDismiss = () => {
    setOpen(false);
    // Revalidate the layout to pick up cookie changes (pin-in/pin-out)
    revalidator.revalidate();
  };

  return (
    <>
      {/* A zero-height anchor above the page: the row centres in the page
          header's band, and moves down with it under an announcement. No
          z-index here, so the pin-in overlay below is not trapped under it. */}
      <div className="relative h-0">
        <div className="absolute top-[calc(var(--header-height)/2)] left-1/2 z-40 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2 max-md:fixed max-md:top-auto max-md:left-4 max-md:translate-x-0 max-md:translate-y-0 max-md:bottom-[calc(var(--mes-bottom-bar-h,var(--mes-tab-bar-h))+8px)]">
          <ConsolePillButton onClick={() => setOpen(true)}>
            <Avatar
              size="xxs"
              name={user.name}
              src={user.avatarUrl ?? undefined}
            />
            <span className="text-xs font-medium max-w-[130px] truncate">
              {user.name}
            </span>
            <LuChevronDown className="h-3 w-3 text-muted-foreground" />
          </ConsolePillButton>
          {children}
        </div>
      </div>

      {open && (
        <PinInOverlay
          companyId={companyId}
          locationEmployeeIds={locationEmployeeIds}
          sessionUserId={sessionUserId}
          hasPinnedUser={!!user}
          dismissable
          onDismiss={handleDismiss}
        />
      )}
    </>
  );
}

/** A pill in the console row: the operator's, or one passed beside it. */
export const ConsolePillButton = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<"button">
>(function ConsolePillButton({ className, type = "button", ...props }, ref) {
  return (
    <button
      ref={ref}
      // oxlint-disable-next-line react/button-has-type -- defaults to "button"; a caller may pass another
      type={type}
      className={cn(
        "relative flex items-center gap-2 rounded-full border bg-card/90 backdrop-blur-md px-3 py-1.5 shadow-lg transition-[box-shadow,scale] duration-200 hover:shadow-xl active:scale-[0.98] select-none",
        className
      )}
      {...props}
    />
  );
});
