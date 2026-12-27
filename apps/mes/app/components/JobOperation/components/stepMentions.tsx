// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ItemsSummaryTable } from "./Step";

/** The parts a step's description @-mentions, for `StepMedia`'s `renderMentions`. */
export function renderStepMentions(itemIds: string[]) {
  return <ItemsSummaryTable itemsIds={itemIds} />;
}
