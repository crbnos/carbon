// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @carbon/planning — the planning engines (MRP + finite scheduling), run
// in-process in Node. Every entry point takes an injected Kysely handle (and,
// for MRP, a service-role Supabase client); callers authenticate first.
// Server-only — pulls in pg/Kysely and @logtape, so import from route actions,
// *.service.ts, *.server.ts, or @carbon/jobs handlers, never client code.

// Material Requirements Planning.
export {
  type MrpDeps,
  type MrpPayload,
  type MrpResult,
  runMrp
} from "./mrp/mrp.ts";
export {
  PLANNING_RUN_CHANGE_LIMIT,
  type PlanningRunTrigger
} from "./mrp/planning-run-log.ts";
// When open supply arrives (one rule for the projection, the reschedule check
// and the item planning chart).
export {
  DEFAULT_LEAD_TIME_DAYS,
  jobCompletionDate,
  purchaseOrderLineArrivalDate
} from "./mrp/supply-date.ts";
// Free stock per week (available to promise): the flows and the rule the
// delivery date check promises with, charted on the item planning tab.
export {
  freeStockByWeek,
  loadSupplyAndDemand,
  supplyAndDemandKey
} from "./promising/available-to-promise.ts";
// How many of an item can be made now, through every BOM level, and what limits it.
export {
  type Buildable,
  type BuildableItem,
  type BuildableJobShortage,
  computeBuildable,
  loadBuildable
} from "./promising/buildable.ts";
export {
  buildDecisionInputs,
  type CapacityAnswer,
  checkDeliveryDates,
  type DeliveryDateConstraint,
  type DeliveryDateControl,
  type DeliveryDateLine,
  type DeliveryDateResult,
  type DeliveryDateStatus,
  type DeliveryLineMethod,
  decideDeliveryDate,
  type ExtraDemand
} from "./promising/delivery-date-check.ts";
// Finite scheduling (formerly reached via @carbon/database/scheduling).
export {
  type CalendarWindow,
  subtractIntervals
} from "./scheduling/calendar-utils.ts";
export { remainingWorkHours } from "./scheduling/duration-calculator.ts";
export { SCHEDULING_HORIZON_DAYS } from "./scheduling/finite-context.ts";
export {
  closeHolidays,
  downtimeOutages,
  type LadderShiftRow,
  resolveLocationWindows,
  resolveWorkCenterWindows,
  staysDownPastPlannedEnd,
  type WorkCenterAvailabilityInput
} from "./scheduling/machine-availability.ts";
export { subtractDates } from "./scheduling/people-utils.ts";
export {
  type QuoteLeadTimeForecast,
  type QuoteLeadTimeScenario,
  runQuoteLeadTimeWhatIf
} from "./scheduling/quote-lead-time.ts";
export {
  type ExpediteWhatIfResult,
  type LocationScheduleResult,
  type NewlyLateJob,
  runExpediteWhatIf,
  runLocationSchedule
} from "./scheduling/run-schedule.ts";
