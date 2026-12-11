// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { parseRampBillId } from "../bill-link";

const BILL = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OTHER = "11111111-2222-4333-8444-555555555555";

// A person pastes whatever Ramp shows them; a wrong id links the wrong bill.
describe("parseRampBillId", () => {
  it.each([
    BILL,
    `  ${BILL}\n`,
    BILL.toUpperCase(),
    `https://app.ramp.com/bill-pay/bills/${BILL}`,
    `https://app.ramp.com/bill-pay/bills/edit/${BILL}?tab=details`,
    `https://app.ramp.com/${OTHER}/bill-pay/bills/${BILL}`
  ])("reads the bill id from %s", (text) => {
    expect(parseRampBillId(text)).toBe(BILL);
  });

  it.each([
    "",
    "INV-1001",
    "https://app.ramp.com/bill-pay/bills",
    BILL.slice(0, -1),
    `${BILL} ${OTHER}`
  ])("names no one bill in %j", (text) => {
    expect(parseRampBillId(text)).toBeNull();
  });
});
