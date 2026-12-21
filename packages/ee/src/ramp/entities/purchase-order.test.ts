// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { expect, it } from "vitest";
import { toRampPurchaseOrderNumber } from "./purchase-order";

/**
 * Ramp's `purchase_order_number` handling, mapped live against the sandbox on
 * 2026-09-26 and documented nowhere:
 *
 * | sent          | stored          |
 * |---------------|-----------------|
 * | `PO000002`    | `2`             |
 * | `PO000123`    | `123`           |
 * | `PO-000004`   | rejected (→ `4`)|
 * | `PO000004-1`  | `PO000004-1`    |
 * | `PO000004-A`  | `PO000004-A-1`  |
 *
 * Uniqueness is enforced on the REDUCED value, which is why an unsuffixed Carbon
 * readable id collides with whatever the customer's Ramp account already holds.
 * Only a numeric suffix is stored as sent.
 */
it("toRampPurchaseOrderNumber gives the form Ramp stores as sent", () => {
  expect(toRampPurchaseOrderNumber("PO000004")).toBe("PO000004-1");
});
