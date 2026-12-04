// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PaymentRequestStatus = Database["public"]["Enums"]["paymentRequestStatus"];

/**
 * A supplier payment request (`paymentRequestTransitions`), plus the release a payment void makes.
 */
export const paymentRequestStatus = /* @__PURE__ */ defineMachine<
  PaymentRequestStatus,
  "open" | "editable"
>({
  table: "paymentRequest",
  column: "status",
  noun: "payment request",
  states: ["Planned", "Ready", "Sent", "Paid", "Cancelled"],
  initial: ["Planned", "Ready"],
  moves: {
    Planned: ["Ready", "Paid", "Cancelled"],
    Ready: ["Planned", "Sent", "Paid", "Cancelled"],
    Sent: ["Paid", "Cancelled"],
    // `releasePaymentRequestsOfPayment`, when the payment is voided.
    Paid: ["Planned"],
    // A Ramp payment can still arrive for a request Carbon sent before it was cancelled.
    Cancelled: ["Paid"]
  },
  sets: {
    open: ["Planned", "Ready", "Sent"],
    editable: ["Planned", "Ready"]
  }
});
