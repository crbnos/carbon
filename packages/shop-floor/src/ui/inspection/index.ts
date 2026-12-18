// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

export type {
  InspectionSaveTarget,
  InspectionScreenConfig,
  InspectionSend
} from "./context";
export { InspectionScreenProvider, useInspectionScreen } from "./context";
export type { InspectionLotAction } from "./InspectionLotActions";
export {
  CompletePassedButton,
  InspectionHeaderAction,
  InspectionLotActions,
  InspectionLotPhoneBar,
  InspectionTimerButton,
  timerToggleColor
} from "./InspectionLotActions";
export {
  InspectionLotBody,
  InspectionLotHeader,
  InspectionLotMetaBar,
  InspectionLotProduction
} from "./InspectionLotLayout";
export { FAIL_TONE, PASS_TONE, PassFailButtons } from "./PassFail";
export type * from "./types";
export type { InspectionLotState } from "./useInspectionLotState";
export {
  inspectionStatusVariant,
  useInspectionLotState
} from "./useInspectionLotState";
