// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

export type {
  InspectionSaveTarget,
  InspectionScreenConfig,
  InspectionSend
} from "./context";
export { InspectionScreenProvider } from "./context";
export type {
  InspectionAddSample,
  InspectionLotAction,
  InspectionRunMode
} from "./InspectionLotActions";
// Slot-sized: what a host returns from `renderCompletePassed`.
export { CompletePassedButton } from "./InspectionLotActions";
export type {
  InspectionRunBack,
  InspectionRunProps,
  InspectionTimerType,
  ScreenChrome
} from "./InspectionRun";
export { InspectionRun } from "./InspectionRun";
// Slot-sized: a step row's and a result's pass or fail.
export { PassFailButtons } from "./PassFail";
export type * from "./types";
export type { InspectionLotState } from "./useInspectionLotState";
export { useInspectionLotState } from "./useInspectionLotState";
