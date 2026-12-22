// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MentionSuggestion } from "@carbon/react/Editor";
import { distinctItemText, partLinkLabel } from "@carbon/utils/items";
import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { MethodItemTypeIcon } from "~/components/Icons";
import { useItems } from "~/stores";

/**
 * The parts a work instruction can @-mention: the method's own materials
 * first, then every other active item, so a part outside the bill of
 * materials can still be named. Built from the item list the app already
 * holds; the editor searches it as the author types.
 */
export function useItemMentions(
  materialItemIds: Iterable<string | null | undefined>
): MentionSuggestion[] {
  const { t } = useLingui();
  const [items] = useItems();
  // A new Set each render would rebuild the list each render: key on the ids.
  const ids = [...materialItemIds]
    .filter((id): id is string => !!id)
    .sort()
    .join(",");
  return useMemo(() => {
    const onMethod = new Set(ids ? ids.split(",") : []);
    const materials: MentionSuggestion[] = [];
    const others: MentionSuggestion[] = [];
    for (const item of items) {
      const isMaterial = onMethod.has(item.id);
      if (!isMaterial && !item.active) continue;
      const suggestion: MentionSuggestion = {
        id: item.id,
        label: item.name || item.readableIdWithRevision,
        helper: item.name
          ? distinctItemText(item.name, item.readableIdWithRevision)
          : undefined,
        chipLabel: partLinkLabel(item),
        group: isMaterial ? t`Materials` : t`All items`,
        icon: <MethodItemTypeIcon type={item.type} className="size-4" />
      };
      (isMaterial ? materials : others).push(suggestion);
    }
    return [...materials, ...others];
  }, [items, ids, t]);
}
