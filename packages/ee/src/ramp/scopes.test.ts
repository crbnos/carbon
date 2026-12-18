// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  missingRampScopes,
  RAMP_OAUTH_SCOPES,
  RAMP_PROVIDER_SCOPES,
  RAMP_PUSH_ONLY_OAUTH_SCOPES,
  RAMP_PUSH_ONLY_SCOPES
} from "./scopes";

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

describe("missingRampScopes", () => {
  const without = (scopes: readonly string[], scope: string) =>
    scopes.filter((granted) => granted !== scope);

  it("names each scope the mode needs and the grant lacks", () => {
    expect(
      missingRampScopes(
        "provider",
        without(RAMP_PROVIDER_SCOPES, "repayments:read")
      )
    ).toEqual(["repayments:read"]);
  });

  it("asks a push-only install only for the push-only scopes", () => {
    expect(missingRampScopes("push-only", [...RAMP_PUSH_ONLY_SCOPES])).toEqual(
      []
    );
    expect(missingRampScopes("provider", [...RAMP_PUSH_ONLY_SCOPES])).toContain(
      "transactions:read"
    );
  });

  // An install connected with the switch off must not turn unhealthy for it,
  // nor ask a company's own app for a scope it was not set up with.
  it("requires the card receipts scope of a push-only grant only while that switch is on", () => {
    expect(RAMP_PUSH_ONLY_OAUTH_SCOPES).not.toContain("receipts:read");
    expect(missingRampScopes("push-only", [...RAMP_PUSH_ONLY_SCOPES])).toEqual(
      []
    );
    expect(
      missingRampScopes("push-only", [...RAMP_PUSH_ONLY_SCOPES], {
        pullOrderCardReceipts: false
      })
    ).toEqual([]);
    expect(
      missingRampScopes("push-only", [...RAMP_PUSH_ONLY_SCOPES], {
        pullOrderCardReceipts: true
      })
    ).toEqual(["receipts:read"]);
    expect(
      missingRampScopes(
        "push-only",
        [...RAMP_PUSH_ONLY_SCOPES, "receipts:read"],
        { pullOrderCardReceipts: true }
      )
    ).toEqual([]);
  });

  it("does not judge a grant with no scopes recorded", () => {
    expect(missingRampScopes("provider", undefined)).toEqual([]);
    expect(missingRampScopes("provider", [])).toEqual([]);
  });
});
