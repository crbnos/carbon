// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The operator screens, each whole: `JobOperationRun`, `AssemblyRun`,
// `InspectionRun`. A host passes data, callbacks and slots; the layout parts
// stay inside this package. Besides the screens this exports only their prop
// types, their providers and config, the pieces a host draws inside a slot,
// and the header family the MES's other work screens use. The
// `shop-floor-ui-exports` check in `@carbon/checks` holds this list.
export * from "./assembly";
export type { InstructionsConfig } from "./context";
export * from "./inspection";
export type {
  Deferred,
  JobOperationChrome,
  JobOperationDue,
  JobOperationFacts,
  JobOperationLink,
  JobOperationProcedure,
  JobOperationRecordSet,
  JobOperationRunProps,
  JobOperationSheetActions,
  JobOperationSummary
} from "./JobOperationRun";
export { JobOperationRun } from "./JobOperationRun";
export {
  MentionCard,
  MentionCardActions,
  MentionCardFigures,
  MentionCardHint,
  MentionCardLoading,
  MentionCardNote
} from "./MentionCard";
export type { CorrectionSummaryProps } from "./CorrectionSummary";
export { CorrectionSummary } from "./CorrectionSummary";
export type { MentionTarget, RenderMention } from "./MentionLinks";
export { OPERATOR_SCREEN_CONTAINER } from "./OperatorScreen";
export { ProcedureStepTypeIcon } from "./ProcedureStepTypeIcon";
export {
  completeButtonClass,
  joinDetails,
  ScreenAppBar,
  ScreenAppBarBack,
  ScreenBottomBar,
  ScreenHeader,
  ScreenHeaderAction,
  ScreenHeaderBack,
  ScreenHeaderClock,
  ScreenHeaderTimer
} from "./ScreenHeader";
export { StepMedia } from "./StepMedia";
export { useEventTotals } from "./useEventTotals";
export { useMeasurementLimits } from "./useMeasurementLimits";
