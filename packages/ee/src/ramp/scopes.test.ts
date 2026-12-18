// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  canSendRampOrderFiles,
  missingRampScopes,
  RAMP_OAUTH_SCOPES,
  RAMP_PROVIDER_SCOPES,
  RAMP_PUSH_ONLY_OAUTH_SCOPES,
  RAMP_PUSH_ONLY_SCOPES,
  rampConnectScopes
} from "./scopes";

const ORDER_FILE_SCOPES = ["unified_requests:read", "unified_requests:write"];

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

  // An install connected with a switch off must not turn unhealthy for it.
  it.each([
    {
      mode: "push-only",
      base: RAMP_PUSH_ONLY_SCOPES,
      name: "pullOrderCardReceipts",
      scopes: ["receipts:read"]
    },
    {
      mode: "push-only",
      base: RAMP_PUSH_ONLY_SCOPES,
      name: "pushPurchaseOrderFiles",
      scopes: ORDER_FILE_SCOPES
    },
    {
      mode: "provider",
      base: RAMP_PROVIDER_SCOPES,
      name: "pushPurchaseOrderFiles",
      scopes: ORDER_FILE_SCOPES
    }
  ] as const)(
    "requires the scopes of $name in a $mode grant only while it is on",
    ({ mode, base, name, scopes }) => {
      expect(missingRampScopes(mode, [...base])).toEqual([]);
      expect(missingRampScopes(mode, [...base], { [name]: false })).toEqual([]);
      expect(missingRampScopes(mode, [...base], { [name]: true })).toEqual([
        ...scopes
      ]);
      expect(
        missingRampScopes(mode, [...base, ...scopes], { [name]: true })
      ).toEqual([]);
    }
  );

  it("does not judge a grant with no scopes recorded", () => {
    expect(missingRampScopes("provider", undefined)).toEqual([]);
    expect(missingRampScopes("provider", [])).toEqual([]);
  });

  // Such a grant holds none of a switch's scopes, so the switch sends nothing.
  it("names a switch's scopes to a grant with no scopes recorded while it is on", () => {
    expect(
      missingRampScopes("provider", undefined, { pushPurchaseOrderFiles: true })
    ).toEqual(ORDER_FILE_SCOPES);
  });
});

// A company's own Ramp app may be set up without a switch's scopes: asking for
// them before the switch is on would refuse that company's connect.
describe("rampConnectScopes", () => {
  it.each([undefined, {}, { pushPurchaseOrderFiles: "false" }])(
    "asks for no switch's scopes with %j stored",
    (stored) => {
      expect(rampConnectScopes("push-only", stored)).toEqual([
        ...RAMP_PUSH_ONLY_OAUTH_SCOPES
      ]);
      expect(rampConnectScopes("provider", stored)).toEqual([
        ...RAMP_OAUTH_SCOPES
      ]);
    }
  );

  it("asks for a switch's scopes once it is stored on, in that switch's mode", () => {
    const on = { pushPurchaseOrderFiles: "true", pullOrderCardReceipts: true };
    expect(rampConnectScopes("push-only", on)).toEqual([
      ...RAMP_PUSH_ONLY_OAUTH_SCOPES,
      "receipts:read",
      ...ORDER_FILE_SCOPES
    ]);
    expect(rampConnectScopes("provider", on)).toEqual([
      ...RAMP_OAUTH_SCOPES,
      ...ORDER_FILE_SCOPES
    ]);
  });
});

describe("canSendRampOrderFiles", () => {
  it("needs both request scopes in the grant", () => {
    expect(canSendRampOrderFiles([...ORDER_FILE_SCOPES])).toBe(true);
    expect(canSendRampOrderFiles(["unified_requests:read"])).toBe(false);
    expect(canSendRampOrderFiles(undefined)).toBe(false);
  });
});
