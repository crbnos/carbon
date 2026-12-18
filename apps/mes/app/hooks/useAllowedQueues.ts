// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useRouteData } from "@carbon/react";
import { path } from "#/utils/path";
import type { QueueKey } from "#/utils/queues";

const NONE: QueueKey[] = [];

type ShellAccess = { queues: QueueKey[]; canAdjustInventory: boolean };

/** The queues the acting user may open, as the MES shell loader worked them out. */
export function useAllowedQueues(): QueueKey[] {
  const data = useRouteData<ShellAccess>(path.to.authenticatedRoot);
  return data?.queues ?? NONE;
}

/** Whether the acting user may add or remove stock (Add Inventory, Add stock). */
export function useCanAdjustInventory(): boolean {
  const data = useRouteData<ShellAccess>(path.to.authenticatedRoot);
  return data?.canAdjustInventory ?? false;
}
