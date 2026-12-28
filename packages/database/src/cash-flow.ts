// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Constants } from "./constants";

export const CASH_FLOW_CATEGORIES = Constants.public.Enums.cashFlowCategory;

export type CashFlowCategory = (typeof CASH_FLOW_CATEGORIES)[number];

/** The chart shows this default when an account has no explicit category. */
export function defaultCashFlowCategory(
  accountType: string | null | undefined
): CashFlowCategory {
  switch (accountType) {
    case "Bank":
    case "Cash":
      return "Cash";
    case "Fixed Asset":
    case "Investments":
    case "Other Asset":
      return "Investing";
    case "Long Term Liability":
    case "Equity - No Close":
    case "Equity - Close":
    case "Retained Earnings":
      return "Financing";
    default:
      return "Operating";
  }
}
