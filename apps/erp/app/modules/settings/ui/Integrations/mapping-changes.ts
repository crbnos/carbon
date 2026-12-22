// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { z } from "zod";
import type {
  dimensionValueMappingEntrySchema,
  dimensionValueRefSchema,
  taxCodeMappingEntrySchema,
  taxCodeMappingRefSchema
} from "~/modules/settings/settings.models";

type TaxCodeMappingEntry = z.infer<typeof taxCodeMappingEntrySchema>;
type TaxCodeMappingRef = z.infer<typeof taxCodeMappingRefSchema>;
type DimensionValueMappingEntry = z.infer<
  typeof dimensionValueMappingEntrySchema
>;
type DimensionValueRef = z.infer<typeof dimensionValueRefSchema>;

/**
 * A provider account picked for one Carbon account on the Account Mapping tab
 * ("" for a cleared pick), and the saved mapping the row showed when it was
 * picked (null when unmapped).
 */
export type AccountPick = { externalId: string; from: string | null };

/**
 * The provider account a row shows: its pick while the saved mapping is the
 * one the pick was made on, else the saved mapping. A pick made on a mapping
 * that changed since (another save on the page, or a reload after another
 * person's) is dropped, so it never clears or replaces a mapping the person
 * did not see.
 */
export function shownAccountPick(
  pick: AccountPick | undefined,
  saved: string | null
): string {
  return pick && pick.from === saved ? pick.externalId : (saved ?? "");
}

/**
 * What a save of the Account Mapping tab sends, from the picks of this
 * session and the saved mappings. A pick equal to the saved mapping, a clear
 * of an account with no mapping, and a pick dropped by `shownAccountPick`
 * change nothing. A clear names the provider account it was made on.
 */
export function accountMappingChanges(
  picks: Record<string, AccountPick>,
  saved: ReadonlyMap<string, { externalId: string | null }>
): {
  mapped: { accountId: string; externalId: string }[];
  cleared: { accountId: string; externalId: string }[];
} {
  const mapped: { accountId: string; externalId: string }[] = [];
  const cleared: { accountId: string; externalId: string }[] = [];
  for (const [accountId, pick] of Object.entries(picks)) {
    const current = saved.get(accountId)?.externalId ?? null;
    if (pick.from !== current) continue;
    if (pick.externalId) {
      if (pick.externalId !== current) {
        mapped.push({ accountId, externalId: pick.externalId });
      }
    } else if (current) {
      cleared.push({ accountId, externalId: current });
    }
  }
  return { mapped, cleared };
}

/**
 * What a row's save does to one mapped field: map the value chosen, clear the
 * value the row loaded with, or nothing when the field is as it loaded. A
 * field compared with the live mapping instead would clear one set since the
 * row loaded.
 */
function mappedFieldChange(
  loaded: string | undefined,
  chosen: string | undefined
): { map: string } | { clear: string } | null {
  const was = loaded ?? "";
  const now = chosen ?? "";
  if (now === was) return null;
  return now ? { map: now } : { clear: was };
}

export function taxCodeRowChanges(row: {
  taxCodeId: string;
  salesExternalId?: string;
  purchaseExternalId?: string;
  salesLoadedExternalId?: string;
  purchaseLoadedExternalId?: string;
}): { mappings: TaxCodeMappingEntry[]; clear: TaxCodeMappingRef[] } {
  const changes: ReturnType<typeof taxCodeRowChanges> = {
    mappings: [],
    clear: []
  };
  for (const [direction, loaded, chosen] of [
    ["sales", row.salesLoadedExternalId, row.salesExternalId],
    ["purchase", row.purchaseLoadedExternalId, row.purchaseExternalId]
  ] as const) {
    const change = mappedFieldChange(loaded, chosen);
    if (!change) continue;
    if ("map" in change) {
      changes.mappings.push({
        taxCodeId: row.taxCodeId,
        direction,
        externalId: change.map
      });
    } else {
      changes.clear.push({
        taxCodeId: row.taxCodeId,
        direction,
        externalId: change.clear
      });
    }
  }
  return changes;
}

export function dimensionValueRowChanges(row: {
  dimensionId: string;
  valueId: string;
  externalId?: string;
  externalName?: string;
  loadedExternalId?: string;
}): {
  mappings: DimensionValueMappingEntry[];
  clear: DimensionValueRef[];
} {
  const { dimensionId, valueId, externalName } = row;
  const change = mappedFieldChange(row.loadedExternalId, row.externalId);
  if (!change) return { mappings: [], clear: [] };
  return "map" in change
    ? {
        mappings: [
          { dimensionId, valueId, externalId: change.map, externalName }
        ],
        clear: []
      }
    : {
        mappings: [],
        clear: [{ dimensionId, valueId, externalId: change.clear }]
      };
}
