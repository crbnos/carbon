// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import { defaultCashFlowCategory } from "./cash-flow";

it("shows a default cash flow category for each balance sheet account type", () => {
  expect(defaultCashFlowCategory("Bank")).toBe("Cash");
  expect(defaultCashFlowCategory("Cash")).toBe("Cash");
  expect(defaultCashFlowCategory("Accumulated Depreciation")).toBe("Operating");
  expect(defaultCashFlowCategory("Accounts Receivable")).toBe("Operating");
  expect(defaultCashFlowCategory("Inventory")).toBe("Operating");
  expect(defaultCashFlowCategory("Accounts Payable")).toBe("Operating");
  expect(defaultCashFlowCategory("Credit Card")).toBe("Operating");
  expect(defaultCashFlowCategory("Tax")).toBe("Operating");
  expect(defaultCashFlowCategory("Fixed Asset")).toBe("Investing");
  expect(defaultCashFlowCategory("Investments")).toBe("Investing");
  expect(defaultCashFlowCategory("Other Asset")).toBe("Investing");
  expect(defaultCashFlowCategory("Long Term Liability")).toBe("Financing");
  expect(defaultCashFlowCategory("Equity - No Close")).toBe("Financing");
  expect(defaultCashFlowCategory("Equity - Close")).toBe("Financing");
  expect(defaultCashFlowCategory("Retained Earnings")).toBe("Financing");
  expect(defaultCashFlowCategory("Custom Type")).toBe("Operating");
  expect(defaultCashFlowCategory(null)).toBe("Operating");
});
