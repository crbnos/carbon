// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ServiceJobStatus = Database["public"]["Enums"]["serviceJobStatus"];
type ServiceEstimateStatus =
  Database["public"]["Enums"]["serviceEstimateStatus"];

/**
 * A service job: started, held, sent for estimate approval, completed, invoiced and cancelled (`SERVICE_JOB_STATUS_TRANSITIONS` plus the posting and estimate moves).
 */
export const serviceJobStatus = /* @__PURE__ */ defineMachine<
  ServiceJobStatus,
  "locked" | "completable"
>({
  table: "serviceJob",
  column: "status",
  noun: "service job",
  states: [
    "Open",
    "Awaiting Approval",
    "In Progress",
    "On Hold",
    "Completed",
    "Invoiced",
    "Cancelled"
  ],
  initial: ["Open", "In Progress"],
  moves: {
    Open: [
      "Awaiting Approval",
      "In Progress",
      "On Hold",
      "Completed",
      "Cancelled"
    ],
    "Awaiting Approval": ["Open", "In Progress", "Cancelled"],
    "In Progress": ["Awaiting Approval", "On Hold", "Completed", "Cancelled"],
    "On Hold": ["Awaiting Approval", "In Progress", "Completed", "Cancelled"],
    // `postServiceJob`'s reopen to In Progress; `createServiceInvoice`.
    Completed: ["In Progress", "Invoiced"],
    // An invoice void (`postSalesInvoice`) or delete (`releaseServiceJobInvoiceStamps`).
    Invoiced: ["Completed"],
    Cancelled: []
  },
  sets: {
    locked: ["Completed", "Invoiced", "Cancelled"],
    completable: ["Open", "In Progress", "On Hold"]
  }
});

/**
 * A service job's estimate: sent, accepted or declined by the customer, and reopened to Draft.
 */
export const serviceJobEstimateStatus =
  /* @__PURE__ */ defineMachine<ServiceEstimateStatus>({
    table: "serviceJob",
    column: "estimateStatus",
    noun: "service estimate",
    states: ["Draft", "Sent", "Accepted", "Declined"],
    initial: ["Draft"],
    moves: {
      Draft: ["Sent"],
      Sent: ["Draft", "Accepted", "Declined"],
      // `reopenServiceJobEstimate`.
      Accepted: ["Draft"],
      // `reopenServiceJobEstimate`; `sendServiceJobEstimate` sends it again.
      Declined: ["Draft", "Sent"]
    }
  });
