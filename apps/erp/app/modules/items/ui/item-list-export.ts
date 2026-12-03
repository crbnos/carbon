// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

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
  unitOfMeasureCode?: string | null;
  tags?: string[] | null;
};

export const ITEM_LIST_EXPORT_VALUES = {
  id: (row: Row) => row.readableIdWithRevision ?? null,
  itemName: (row: Row) => row.name ?? null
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
