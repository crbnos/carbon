// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Badge, HStack, IconButton, useViewport } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { LuSquarePen } from "react-icons/lu";
import AvatarMenu from "~/components/AvatarMenu";
import {
  BoardSidebarToggle,
  CollapsibleSidebarTrigger
} from "~/components/Layout/Navigation/CollapsibleSidebar";
import { useUser } from "~/hooks";
import AskDocs from "./AskDocs";
import Breadcrumbs from "./Breadcrumbs";
import CreateMenu, { useCreateShortcuts } from "./CreateMenu";
import Notifications from "./Notifications";
import Suggestion from "./Suggestion";

const Topbar = () => {
  const { t } = useLingui();
  const user = useUser();
  const notificationsKey = `${user.id}:${user.company.id}`;
  useCreateShortcuts();
  // Phones get the MobileAppBar and MobileDock instead; returning early
  // also keeps the notifications subscription and menus from mounting there.
  const { isPhone } = useViewport();
  if (isPhone) return null;

  return (
    <header className="h-[var(--topbar-height)] grid grid-cols-[1fr_auto] bg-card border-b border-border text-foreground px-4 top-0 sticky z-10 items-center">
      <div className="flex-1 hidden md:flex items-center gap-3 h-full">
        <BoardSidebarToggle />
        {/* A page without a table has no other way to reopen the sidebar.
            `ml-0` lines it up with the board button in this slot. */}
        <CollapsibleSidebarTrigger className="ml-0" />
        <Breadcrumbs />
        {user.company.isSandbox ? (
          <Badge variant="yellow" title={t`Emails go only to your team`}>
            <Trans>Sandbox</Trans>
          </Badge>
        ) : null}
      </div>
      <HStack spacing={1} className="flex-1 justify-end py-2">
        <div className="hidden sm:block">
          <AskDocs />
        </div>
        <div className="hidden sm:block">
          <Suggestion />
        </div>
        <CreateMenu
          trigger={
            <IconButton
              aria-label={t`Create`}
              icon={<LuSquarePen />}
              variant="ghost"
            />
          }
        />

        <Notifications key={notificationsKey} />

        <AvatarMenu />
      </HStack>
    </header>
  );
};

export default Topbar;
