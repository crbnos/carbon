// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Permission } from "@carbon/auth";

export type ListItem = {
  id: string;
  name: string;
};

export type PinnedInUser = {
  userId: string;
  name: string;
  avatarUrl: string | null;
  pinnedAt: number;
};

/** A person the console operator picker lists. */
export type ConsoleOperator = {
  id: string;
  name: string;
  avatarUrl: string | null;
};

export type UserContext = {
  locationId: string;
  companyId: string;
  /** The account the terminal is signed in with (the station account in console mode). */
  sessionUserId: string;
  consoleMode: boolean;
  /**
   * Console mode as `userMiddleware` found it for a console session: `true`,
   * or `null` when the settings could not be read (the session is kept). Not
   * checked — `null` — outside console mode.
   */
  consoleEnabled: boolean | null;
  effectiveUserId: string;
  /** What `authorize` resolved: the pinned operator's grants, else the session user's. */
  permissions: Record<string, Permission>;
  pinnedInUser: PinnedInUser | null;
};
