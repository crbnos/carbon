// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { RAMP_OAUTH_SCOPES, RAMP_PUSH_ONLY_OAUTH_SCOPES } from "./scopes";

/**
 * A wrong scope set fails QUIETLY: Ramp answers `403 DEVELOPER_7100`, the family
 * logs a drain failure and returns nothing, every run, with no failed sync.
 */
describe("Ramp scope sets", () => {
  // What each mode asks a customer to consent to. Without `offline_access` Ramp
  // returns no refresh token, and the install dies in an hour.
  // Ramp permits one connected accounting provider; asking for the write scope
  // takes that seat.
  it("provider mode asks for that, the seat and the families it pulls", () => {
    expect([...RAMP_OAUTH_SCOPES].sort()).toEqual(
      [
        ...RAMP_PUSH_ONLY_OAUTH_SCOPES,
        "accounting:write",
        "cashbacks:read",
        "receipts:read",
        "reimbursements:read",
        "repayments:read",
        "statements:read",
        "transactions:read",
        "transfers:read"
      ].sort()
    );
  });
});
