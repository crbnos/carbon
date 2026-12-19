// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { generateKanbanLabelZPL } from "./KanbanLabelZPL";
import { generatePickLabelZPL } from "./PickLabelZPL";
import { generateProductLabelZPL } from "./ProductLabelZPL";
import { generateStorageUnitLabelZPL } from "./StorageUnitLabelZPL";

export type { KanbanLabelAction, KanbanLabelItem } from "./KanbanLabelZPL";
export { canHoldKanbanLabel, kanbanLabelCode } from "./KanbanLabelZPL";
export { canHoldPickLabel, pickLabelPageSize } from "./PickLabelZPL";
export { isAtLeast3x2 } from "./label-fit";
export type { StorageUnitLabelItem } from "./StorageUnitLabelZPL";
export { generateTestLabelZPL } from "./TestLabelZPL";
export type { ZplLabelGeometry } from "./utils";
export { getZplLabelGeometry, zplFieldData, zplLabelHeader } from "./utils";
export {
  generateKanbanLabelZPL,
  generatePickLabelZPL,
  generateProductLabelZPL,
  generateStorageUnitLabelZPL
};
