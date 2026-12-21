// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type FixedAssetStatus = Database["public"]["Enums"]["fixedAssetStatus"];

/**
 * A fixed asset's life: registered, built up while Under Construction, depreciated, and disposed by a disposal, a sale or a return to stock.
 */
export const fixedAssetStatus = /* @__PURE__ */ defineMachine<
  FixedAssetStatus,
  "returnable" | "adjustable" | "rentable" | "sellable"
>({
  table: "fixedAsset",
  column: "status",
  noun: "fixed asset",
  states: [
    "Draft",
    "Active",
    "Fully Depreciated",
    "Disposed",
    "Under Construction"
  ],
  initial: ["Draft", "Active", "Under Construction"],
  moves: {
    Draft: ["Active", "Under Construction"],
    Active: ["Fully Depreciated", "Disposed", "Under Construction"],
    "Fully Depreciated": ["Active", "Disposed", "Under Construction"],
    Disposed: [],
    "Under Construction": ["Active"]
  },
  sets: {
    returnable: ["Active", "Fully Depreciated"],
    adjustable: ["Active", "Fully Depreciated"],
    rentable: ["Active", "Fully Depreciated"],
    sellable: ["Active", "Fully Depreciated"]
  }
});
