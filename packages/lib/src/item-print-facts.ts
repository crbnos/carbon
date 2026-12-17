// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { formatDate } from "@carbon/utils/date";

type ShelfLifeMode = Database["public"]["Enums"]["shelfLifeMode"];

/** What a document or label prints for an item's shelf-life mode. English: labels and the print queue have no locale. */
export const SHELF_LIFE_TYPE_LABELS: Record<ShelfLifeMode, string> = {
  "Fixed Duration": "Fixed Shelf Life",
  Calculated: "Inherit From Materials",
  "Set on Receipt": "Entered At Receipt"
};

/** An item with no shelf-life row is not managed and prints nothing. */
export function shelfLifeTypeLabel(mode: ShelfLifeMode | null | undefined) {
  return mode ? (SHELF_LIFE_TYPE_LABELS[mode] ?? "") : "";
}

/**
 * The tracking a label prints: the item's own when Serial or Batch, else the
 * unit's shape, so a job unit of an Inventory-tracked part still prints its
 * number and quantity.
 */
export function labelTrackingType(
  itemTrackingType: string | null | undefined,
  quantity: number
): "Serial" | "Batch" {
  if (itemTrackingType === "Serial" || itemTrackingType === "Batch") {
    return itemTrackingType;
  }
  return quantity > 1 ? "Batch" : "Serial";
}

/** The data type flags of a custom field that change how its value prints. */
export type CustomFieldPrintType = {
  isBoolean: boolean;
  isDate: boolean;
  isUser: boolean;
  isCustomer: boolean;
  isSupplier: boolean;
};

/** Which name lookup a custom field's value needs, if any. */
export function customFieldNameKind(
  dataType: CustomFieldPrintType | null | undefined
): "user" | "customer" | "supplier" | null {
  if (dataType?.isUser) return "user";
  if (dataType?.isCustomer) return "customer";
  if (dataType?.isSupplier) return "supplier";
  return null;
}

/**
 * A custom field value as printed: Yes or No for a boolean, a date in the
 * locale, a user, customer or supplier as its name. An empty value prints "".
 */
export function formatCustomFieldValue(
  value: unknown,
  dataType: CustomFieldPrintType | null | undefined,
  names: ReadonlyMap<string, string>,
  locale: string
): string {
  // A switched-off Yes/No field is stored as "" or left out, never `false`.
  if (dataType?.isBoolean) {
    return value === true || value === "true" || value === "on" ? "Yes" : "No";
  }
  if (value == null || value === "") return "";
  if (dataType?.isDate) return formatDate(String(value), undefined, locale);
  if (customFieldNameKind(dataType)) return names.get(String(value)) ?? "";
  if (Array.isArray(value)) return value.map(String).join(", ");
  return String(value);
}
