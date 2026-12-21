// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { RouteRealtimeTable } from "@carbon/database/realtime-tables";
export type Handle = {
  breadcrumb?: any;
  to?: string;
  module?: string;
  // The tables this route shows. The shell (`RouteRealtime`) reloads the page
  // when one of them changes; each must be in REALTIME_TABLES.
  realtime?: RouteRealtimeTable[];
  // The ERP page of the record on screen, for "Back to ERP"; the deepest route's wins.
  erpLink?: (route: {
    params: Record<string, string | undefined>;
    data: any;
  }) => string | undefined;
};

/** Dispatches on the operation's work center: a block starting or ending turns Start off or on. */
export const operationMaintenanceRealtime: RouteRealtimeTable = {
  table: "maintenanceDispatch",
  filter: ({ data }) =>
    data?.operation?.workCenterId
      ? `workCenterId=eq.${data.operation.workCenterId}`
      : false
};

/** Another job's machine time on a one-job work center: the busy banner and Machine Start. */
export const machineOccupancyRealtime: RouteRealtimeTable = {
  table: "productionEvent",
  filter: ({ data }) =>
    data?.oneJobAtATime && data?.operation?.workCenterId
      ? `workCenterId=eq.${data.operation.workCenterId}`
      : false
};

/** The job's other operations, while step order blocks: an earlier step finishing or being canceled lifts it. */
export const stepOrderRealtime: RouteRealtimeTable = {
  table: "jobOperation",
  filter: ({ data }) =>
    data?.gates?.stepOrder && data?.job?.id ? `jobId=eq.${data.job.id}` : false
};

/** The next job, while the next-job rule blocks: pausing or cancelling it lifts the block. */
export const nextJobStatusRealtime: RouteRealtimeTable = {
  table: "job",
  filter: ({ data }) =>
    data?.gates?.nextJob?.jobIds?.length
      ? `id=in.(${data.gates.nextJob.jobIds.join(",")})`
      : false
};

/** The next batch, while the next-job rule blocks: un-releasing it lifts the block. */
export const nextBatchStatusRealtime: RouteRealtimeTable = {
  table: "jobOperationBatch",
  filter: ({ data }) =>
    data?.gates?.nextJob?.batchIds?.length
      ? `id=in.(${data.gates.nextJob.batchIds.join(",")})`
      : false
};

/** The work center's queue, while the next-job rule blocks: the next job starting or a reorder lifts it. */
export const nextJobRealtime: RouteRealtimeTable = {
  table: "jobOperation",
  filter: ({ data }) =>
    data?.gates?.nextJob && data?.operation?.workCenterId
      ? `workCenterId=eq.${data.operation.workCenterId}`
      : false
};

/** The operation's own job: pausing it holds every Start, resuming lifts the hold. */
export const jobHoldRealtime: RouteRealtimeTable = {
  table: "job",
  filter: ({ data }) => (data?.job?.id ? `id=eq.${data.job.id}` : false)
};

/** Everything that lifts or sets a Start gate elsewhere: every operation screen lists it. */
export const startGateRealtime: RouteRealtimeTable[] = [
  jobHoldRealtime,
  operationMaintenanceRealtime,
  machineOccupancyRealtime,
  stepOrderRealtime,
  nextJobRealtime,
  nextJobStatusRealtime,
  nextBatchStatusRealtime
];
