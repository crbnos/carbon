// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The assembly screen is `AssemblyRun`, whole. Its layout parts stay inside
// this folder: a host passes data, callbacks and slots, never its own layout.
export type { AssemblyContainmentAction, AssemblyUnit } from "./AssemblyJob";
export type { AssemblyPart } from "./AssemblyParts";
export type { AssemblySlide, SlideAnnotation } from "./AssemblyReference";
export type {
  AssemblyRunAction,
  AssemblyRunKitPart,
  AssemblyRunPart,
  AssemblyRunProps,
  AssemblyRunTool,
  AssemblyRunUnits,
  AssemblyTimerChrome,
  AssemblyWorkType
} from "./AssemblyRun";
export { AssemblyRun } from "./AssemblyRun";
// Slot-sized: what a host puts in `stepAction`.
export { AssemblyStepDone, AssemblyStepPrimary } from "./AssemblyStep";
export type { AssemblyBarStep, SubAssemblyLabel } from "./AssemblyStepsBar";
