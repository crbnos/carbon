// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Json } from "@carbon/database";
import { getMaterialSizes } from "~/modules/items/items.utils";

/**
 * The item list columns whose CSV value is not the raw row value, by column
 * id. The tables export with these (`meta.exportValue`), and the background
 * CSV export writes the same values (`exportValues` of the item lists).
 * Supplier and item group names come from the lists' `exportNames`.
 */
type Row = {
  name?: string | null;
  readableId?: string | null;
  readableIdWithRevision?: string | null;
  revision?: string | null;
  revisions?: Json | null;
  unitOfMeasureCode?: string | null;
  tags?: string[] | null;
};

export const ITEM_LIST_EXPORT_VALUES = {
  id: (row: Row) => row.readableIdWithRevision ?? null,
  itemName: (row: Row) => row.name ?? null
} satisfies Record<string, (row: Row) => string | null>;

/** A materials list row is the material: it exports the bare material ID, as
 *  the cell shows it, and every size beside it. Sizes are free text, so they
 *  join with "; ", as the CSV export joins any list (`formatExportValue`). */
export const MATERIAL_LIST_EXPORT_VALUES = {
  ...ITEM_LIST_EXPORT_VALUES,
  id: (row: Row) => row.readableId ?? null,
  sizes: (row: Row) => {
    const sizes = getMaterialSizes(row.revisions);
    return sizes.length ? sizes.map(({ size }) => size).join("; ") : null;
  }
} satisfies Record<string, (row: Row) => string | null>;

/** Parts export the bare part number with Revision and Unit of Measure beside
 *  it, under the CSV import field labels, so the file round-trips through the
 *  import wizard. */
export const PART_LIST_EXPORT_VALUES = {
  ...ITEM_LIST_EXPORT_VALUES,
  id: (row: Row) => row.readableId ?? null,
  revision: (row: Row) => row.revision ?? "0",
  unitOfMeasure: (row: Row) => row.unitOfMeasureCode ?? null,
  tags: (row: Row) => (row.tags?.length ? row.tags.join(", ") : null)
} satisfies Record<string, (row: Row) => string | null>;
