// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { PickLabelData } from "@carbon/database/pick-labels";
import { type LabelSize, labelSizes } from "@carbon/utils/labels";
import { DEFAULT_DOCUMENT_FORMATS } from "../utils/formats";
import type { PickLabelSettings } from "./PickLabelLayout";

/**
 * A picked line: 20000 nuts counted for job J000123, going to its hardware
 * insertion operation. Every id and name is made up.
 */
export const pickLabel: PickLabelData = {
  pickingListLineId: "pll_0123456789abcdefghij",
  pickingListReadableId: "PL000012",
  jobReadableId: "J000123",
  customerName: "Acme Industries",
  partReadableId: "DEMO-BRACKET.B",
  itemReadableId: "DEMO-NUT-01",
  itemName: "Demo hex nut",
  quantityPicked: 20000,
  quantityToPick: 20000,
  isShort: false,
  unitOfMeasureCode: "EA",
  jobOperationId: "jo_0123456789abcdefghij",
  operationOrder: 3,
  processName: "Hardware Insertion",
  destinationName: "HARDWARE INSERTION",
  dueDate: "2026-12-01",
  pickerName: "Jane Doe"
};

/** The same line marked Short: 18000 of the 20000 picked. */
export const shortPickLabel: PickLabelData = {
  ...pickLabel,
  isShort: true,
  quantityPicked: 18000
};

/** The MES the codes open, and the default formats. */
export const pickLabelSettings: PickLabelSettings = {
  mesUrl: "https://mes.carbon.ms",
  formats: DEFAULT_DOCUMENT_FORMATS
};

/**
 * The label size `id` names in `labelSizes`.
 *
 * @throws when `labelSizes` has no size `id`.
 */
export function labelSize(id: string): LabelSize {
  const found = labelSizes.find((size) => size.id === id);
  if (!found) throw new Error(`Missing label size ${id}`);
  return found;
}

/**
 * The lines a label of `pickLabel` prints, top to bottom, with what a test
 * changes: the quantity line or lines, the destination lines, the due date as
 * printed, and the gap between the footer's fields (two spaces; a PDF's text
 * extraction folds them into one).
 */
export function pickLabelLines({
  quantity = ["QTY: 20000 EA"],
  destination = ["To: HARDWARE INSERTION", "Op 3 Hardware Insertion"],
  due = "Dec 1, 2026",
  gap = "  "
}: {
  quantity?: string[];
  destination?: string[];
  due?: string;
  gap?: string;
} = {}): string[] {
  return [
    "J000123",
    "Acme Industries",
    "Part: DEMO-BRACKET.B",
    "DEMO-NUT-01",
    "Demo hex nut",
    ...quantity,
    ...destination,
    [`Due ${due}`, "By Jane Doe", "PL000012"].join(gap)
  ];
}
