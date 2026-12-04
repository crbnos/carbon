// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PaymentStatus = Database["public"]["Enums"]["paymentStatus"];

/** A payment: posted, then voided. */
export const paymentStatus = /* @__PURE__ */ defineMachine<PaymentStatus>({
  table: "payment",
  column: "status",
  noun: "payment",
  states: ["Draft", "Posted", "Voided"],
  initial: ["Draft"],
  moves: {
    Draft: ["Posted"],
    Posted: ["Voided"],
    // `upsertLocalPaymentDraft`: the provider settles a payment Carbon had voided, so it is drafted again to post.
    Voided: ["Draft"]
  }
});
