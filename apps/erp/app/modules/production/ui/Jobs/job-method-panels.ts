// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MethodEditorPanels } from "~/modules/items/ui/MethodEditor/state/panels";
import {
  JobOperationPanel,
  JobOperationRowSummary,
  JobStepRecords
} from "./JobMethodPanels";

/** A job's panels in the method editor's inspector, for saved rows. */
export const jobMethodPanels: MethodEditorPanels = {
  operationSummary: JobOperationRowSummary,
  operation: JobOperationPanel,
  step: JobStepRecords
};
