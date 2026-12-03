// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type SupplierStatusType = Database["public"]["Enums"]["supplierStatusType"];

/**
 * A supplier's approval status, set from the supplier form, its onboarding and its deactivation.
 */
export const supplierSupplierStatus =
  /* @__PURE__ */ defineMachine<SupplierStatusType>({
    table: "supplier",
    column: "supplierStatus",
    noun: "supplier",
    states: ["Active", "Inactive", "Pending", "Rejected"],
    initial: ["Active", "Inactive", "Pending", "Rejected"],
    moves: {
      Active: ["Inactive", "Pending", "Rejected"],
      Inactive: ["Active", "Pending", "Rejected"],
      Pending: ["Active", "Inactive", "Rejected"],
      Rejected: ["Active", "Inactive", "Pending"]
    }
  });
