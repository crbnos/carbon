// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ChangeNoticeItemDiff } from "~/modules/items/items.models";
import type { ChangeNoticeAffectedItemWithLabel } from "~/modules/items/items.service";
import type { MakeMethod } from "~/modules/items/types";
import type { PartPropertiesData } from "~/modules/items/ui/Parts/PartProperties";

// Shared type for a change-order affected item + its CO-owned Draft make method.
// Lives in this dedicated file (not in a component) so the sidebar, the detail
// pane, the workspace, and the $id route/loader can all import it without a
// component-to-component dependency.

/**
 * One row of the change notice's affected-item list: what the explorer, the
 * overview and the release dialog read. The $id loader returns one per item.
 */
export type AffectedItemListEntry = {
  affectedItem: ChangeNoticeAffectedItemWithLabel;
  diff?: ChangeNoticeItemDiff;
};

/**
 * One affected item plus its CO-owned Draft make method (edited in the method
 * editor), the change type, and the read-only authoring diff. The
 * $id.$affectedId.details loader assembles it for the open item only.
 */
export type AffectedItemDraft = {
  affectedItem: ChangeNoticeAffectedItemWithLabel;
  // The item the draft edits — the same item for a Version, the new item for
  // Revision / New Part.
  draftItemId: string;
  makeMethod: MakeMethod | null;
  // Attribute/file bundle for the embedded PartProperties editor — set for
  // Part-type Revision / New Part affected items, null otherwise.
  partData: PartPropertiesData | null;
  diff?: ChangeNoticeItemDiff;
};
