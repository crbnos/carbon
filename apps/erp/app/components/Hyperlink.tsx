// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Button, cn, PrefetchLink } from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import type { ComponentProps, PropsWithChildren, ReactNode } from "react";
import { LuPanelRight } from "react-icons/lu";
import type { LinkProps } from "react-router";

const isText = (node: ReactNode) =>
  typeof node === "string" || typeof node === "number";

const Hyperlink = ({
  children,
  className,
  ...props
}:
  | PropsWithChildren<LinkProps>
  | PropsWithChildren<ComponentProps<"span">>) => {
  return "to" in props && props.to ? (
    // `contents` keeps the <link rel="prefetch"> elements React Router injects
    // next to the anchor on hover out of the parent's layout. Without it they
    // land as siblings in the caller's container, and HStack's `space-x-*`
    // (a `:not(:last-child)` margin) hands the anchor a phantom 8px on hover —
    // which reflows the whole table column under `table-layout: auto`.
    <span className="contents">
      <PrefetchLink
        className={cn(
          "group/hyperlink text-foreground font-medium cursor-pointer flex flex-row items-center justify-start gap-3 min-w-0",
          className
        )}
        {...props}
      >
        {/* Phones: a block so long names end in an ellipsis (flex boxes clip).
            Desktop keeps the row and truncates plain text in its own span. */}
        <span className="flex min-w-0 flex-row items-center gap-1 overflow-hidden max-md:block max-md:truncate">
          {isText(children) ||
          (Array.isArray(children) && children.every(isText)) ? (
            <span className="min-w-0 truncate">{children}</span>
          ) : (
            children
          )}
        </span>
        {props.to && props.to !== "#" && (
          // A button's look on a plain <span>: a <button> inside the <a> is
          // interactive content nested in a link, and the link already does
          // what "Open" says. Hidden from the accessibility tree so the link's
          // name stays the record's name. pointer-events-none so clicks fall
          // through to the anchor: a plain click navigates in-tab, a Cmd/Ctrl
          // (or middle) click opens a new tab. Hidden, it gives up its space
          // before the name does; on hover the name truncates to show it.
          <Button
            asChild
            rightIcon={<LuPanelRight />}
            variant="secondary"
            className="min-w-0 overflow-hidden shrink-[999] group-hover/hyperlink:shrink-0 group-focus-within/hyperlink:shrink-0 md:opacity-0 transition-opacity duration-200 group-hover/hyperlink:opacity-100 group-focus-within/hyperlink:opacity-100 focus-visible:opacity-100 no-underline pointer-events-none max-md:hidden"
            size="sm"
          >
            <span aria-hidden="true">
              <Trans>Open</Trans>
            </span>
          </Button>
        )}
      </PrefetchLink>
    </span>
  ) : (
    <span className={cn("text-foreground", className)} {...props}>
      {children}
    </span>
  );
};

export default Hyperlink;
