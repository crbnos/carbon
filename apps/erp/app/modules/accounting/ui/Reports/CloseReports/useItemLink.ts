// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useMemo } from "react";
import { getLinkToItemDetails } from "~/modules/items/ui/Item/ItemForm";
import { useItems } from "~/stores";

/** Links an item of a report to its page. Blank for an item the reader's own
 *  item list does not have. */
export function useItemLink(): (itemId: string | null) => string | undefined {
  const [items] = useItems();
  return useMemo(() => {
    const types = new Map(items.map((item) => [item.id, item.type]));
    return (itemId) => {
      const type = itemId ? types.get(itemId) : undefined;
      // A fixture has no page of its own.
      return itemId && type && type !== "Fixture"
        ? getLinkToItemDetails(type, itemId)
        : undefined;
    };
  }, [items]);
}
