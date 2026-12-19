// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { PickLabel } from "@carbon/database/pick-labels";
import { type LabelSize, labelSizes } from "@carbon/utils/labels";

/**
 * A picked line: 20000 PEM nuts counted for job J000123, going to its
 * hardware insertion operation.
 */
export const pickLabel: PickLabel = {
  pickingListLineId: "pll_0123456789abcdefghij",
  pickingListReadableId: "PL000012",
  jobReadableId: "J000123",
  customerName: "Acme Industries",
  partReadableId: "BRKT-0046.D",
  itemReadableId: "CLS-632-2",
  itemName: "Self-clinching nut 6-32",
  quantityPicked: 20000,
  quantityToPick: 20000,
  isShort: false,
  unitOfMeasureCode: "EA",
  jobOperationId: "jo_0123456789abcdefghij",
  operationOrder: 3,
  processName: "Hardware Insertion",
  destinationName: "HARDWARE INSERTION",
  dueDate: "2026-12-01",
  pickedByName: "Jane Doe"
};

/** The label size `id` names in `labelSizes`. */
export function labelSize(id: string): LabelSize {
  const found = labelSizes.find((size) => size.id === id);
  if (!found) throw new Error(`Missing label size ${id}`);
  return found;
}
