// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { RampApiError } from "@carbon/ee/ramp.server";
import { describe, expect, it } from "vitest";
import {
  countRampSyncFailures,
  describeRampFamilyError,
  isRampFamilyOperation,
  recordRampFamilyError
} from "./ramp-sync-observability";

describe("Ramp sync failure observability", () => {
  it("records a drain failure without erasing item-level failures", () => {
    const result: { failed: number; error?: string } = { failed: 2 };

    recordRampFamilyError(result, new Error("page two unavailable"));

    expect(result).toEqual({
      failed: 3,
      error: "page two unavailable"
    });
  });

  it("counts confirmation failures even when every item was processed", () => {
    expect(
      countRampSyncFailures([
        { failed: 0, confirmError: "confirmation unavailable" },
        { failed: 2 },
        { failed: 0 }
      ])
    ).toBe(3);
  });
});

describe("describeRampFamilyError", () => {
  it("names a missing scope, which only a reconnect fixes", () => {
    const described = describeRampFamilyError(
      new RampApiError(403, "DEVELOPER_7100", "scope not allowed")
    );

    expect(described.errorCode).toBe("RAMP_SCOPE_MISSING");
    expect(described.message).toContain("Reconnect Ramp");
    expect(described.message).toContain("scope not allowed");
  });

  it.each<[string, unknown]>([
    ["another 403", new RampApiError(403, "DEVELOPER_7001", "forbidden")],
    ["a server error", new RampApiError(500, undefined, "unavailable")],
    ["a thrown value that is not an error", "page two unavailable"]
  ])("reports %s as a failed family", (_label, error) => {
    expect(describeRampFamilyError(error).errorCode).toBe("RAMP_FAMILY_FAILED");
  });
});

describe("isRampFamilyOperation", () => {
  it("leaves only the purchase order and bill pushes to the push drain", () => {
    expect(isRampFamilyOperation("bill", "pull-from-accounting")).toBe(true);
    expect(isRampFamilyOperation("paymentRequest", "push-to-accounting")).toBe(
      true
    );
    expect(isRampFamilyOperation("attachment", "push-to-accounting")).toBe(
      true
    );
    expect(isRampFamilyOperation("bill", "push-to-accounting")).toBe(false);
    expect(isRampFamilyOperation("purchaseOrder", "push-to-accounting")).toBe(
      false
    );
  });
});
