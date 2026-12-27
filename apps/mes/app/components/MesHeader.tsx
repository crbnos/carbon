// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { SidebarTrigger, useViewport } from "@carbon/react";
import {
  ScreenBottomBar,
  ScreenHeader,
  ScreenHeaderBack
} from "@carbon/shop-floor/ui";
import type { ComponentProps, ReactNode } from "react";
import { Link } from "react-router";
import { useMesBottomBar } from "./MesBottomBar";

/**
 * `ScreenHeader` in the MES: the sidebar trigger first and a router link
 * back. Phones render `MesAppBar` instead, and only one of the two mounts,
 * so the timers' forms (their ids and test ids) exist once on the page.
 */
export function MesHeader({
  back,
  ...props
}: Omit<ComponentProps<typeof ScreenHeader>, "leading" | "back"> & {
  back?: { to: string; label: ReactNode };
}) {
  const { isPhone } = useViewport();
  if (isPhone) return null;

  return (
    <ScreenHeader
      {...props}
      leading={<SidebarTrigger className="size-9" />}
      back={back ? <MesHeaderBack to={back.to} label={back.label} /> : null}
    />
  );
}

/** `ScreenHeaderBack` as a router link. */
export function MesHeaderBack({ to, label }: { to: string; label: ReactNode }) {
  return (
    <ScreenHeaderBack label={label}>
      <Link to={to} />
    </ScreenHeaderBack>
  );
}

/** `ScreenBottomBar` that lifts the MES toasts above itself. */
export function MesBottomBar({
  children,
  className
}: {
  children: ReactNode;
  className?: string;
}) {
  const ref = useMesBottomBar();
  return (
    <ScreenBottomBar barRef={ref} className={className}>
      {children}
    </ScreenBottomBar>
  );
}
