// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useRouteData } from "@carbon/react";
import { useFetcher } from "react-router";
import { changelogFlagKey } from "~/modules/users/users.models";
import type { ChangelogPanelEntry } from "~/modules/users/users.service";
import { path } from "~/utils/path";
import { useResolved } from "./useResolved";
import { useUser } from "./useUser";

/**
 * Dismissing sets the user flag `changelog:<slug>`, so it holds on every device;
 * a newer entry has a new slug and shows again.
 */
export function useChangelogPanel(): {
  entry: ChangelogPanelEntry | null;
  isOpen: boolean;
  dismiss: () => void;
} {
  const { flags } = useUser();
  const data = useRouteData<{
    changelog?: Promise<ChangelogPanelEntry | null>;
  }>(path.to.authenticatedRoot);
  const entry = useResolved(data?.changelog, null);
  const flagKey = entry ? changelogFlagKey(entry.slug) : null;
  const fetcher = useFetcher({ key: "changelog-dismiss" });

  const isPendingDismiss =
    flagKey !== null && fetcher.formData?.get("flag") === flagKey;
  const isDismissed =
    isPendingDismiss || (flagKey !== null && flags[flagKey] === true);

  const dismiss = () => {
    if (!flagKey) return;
    fetcher.submit(
      { intent: "flag", flag: flagKey, value: "true" },
      { method: "POST", action: path.to.acknowledge }
    );
  };

  return { entry, isOpen: entry !== null && !isDismissed, dismiss };
}
