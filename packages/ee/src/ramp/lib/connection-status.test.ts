// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  CARBON_PROVIDER_NAME,
  extractConnections,
  isCarbonConnection,
  isConnectionLinked,
  rampAccountingIntegration,
  resolveConnectedProviderName
} from "./connection-status";

/**
 * The fixtures below are REAL responses captured from the Ramp sandbox on
 * 2026-09-25, not invented shapes.
 */

/** Before uninstall: Carbon holds the seat. */
const LINKED = {
  connections: [
    {
      id: "06c58d3c-a4d3-4f5e-b2f1-fd4b95822389",
      status: "linked",
      is_active: true,
      connection_type: "API",
      remote_provider_name: "Carbon",
      last_linked_at: "2026-08-28T05:13:43+00:00"
    }
  ]
};

/**
 * After `DELETE /accounting/connection` (204). The record SURVIVES, still
 * carrying the provider name — this tombstone is the whole reason the status
 * filter exists.
 */
const TOMBSTONE = {
  connections: [
    {
      id: "06c58d3c-a4d3-4f5e-b2f1-fd4b95822389",
      status: "unlinked",
      is_active: false,
      settings: null,
      connection_type: "API",
      remote_provider_name: "Carbon",
      last_linked_at: "2026-08-28T05:13:43+00:00"
    }
  ]
};

describe("isConnectionLinked", () => {
  it("accepts the three live statuses, case-insensitively", () => {
    for (const status of ["linked", "active", "connected", "LINKED"]) {
      expect(isConnectionLinked(status)).toBe(true);
    }
  });

  it("rejects the unlinked tombstone and absent statuses", () => {
    for (const status of ["unlinked", "disconnected", "", null, undefined]) {
      expect(isConnectionLinked(status)).toBe(false);
    }
  });
});

describe("extractConnections", () => {
  it("reads Ramp's own envelope, the data envelope, and a bare array", () => {
    expect(extractConnections(LINKED)).toHaveLength(1);
    expect(extractConnections({ data: [{ status: "linked" }] })).toHaveLength(
      1
    );
    expect(extractConnections([{ status: "linked" }])).toHaveLength(1);
  });

  it("yields nothing for shapes that carry no list", () => {
    for (const value of [null, undefined, {}, 42, "nope"]) {
      expect(extractConnections(value)).toEqual([]);
    }
  });
});

describe("resolveConnectedProviderName", () => {
  it("skips a tombstone to find the live connection behind it", () => {
    // The realistic push-only state: Carbon disconnected, someone else linked.
    const mixed = {
      connections: [
        ...TOMBSTONE.connections,
        { status: "linked", remote_provider_name: "Rillet" }
      ]
    };
    expect(resolveConnectedProviderName(mixed)).toBe("Rillet");
  });
});

describe("isCarbonConnection", () => {
  it("identifies Carbon's own connection, case-insensitively", () => {
    expect(isCarbonConnection({ remote_provider_name: "Carbon" })).toBe(true);
    expect(isCarbonConnection({ remote_provider_name: "carbon" })).toBe(true);
    expect(CARBON_PROVIDER_NAME).toBe("Carbon");
  });

  it("rejects another system's connection and an unnamed one", () => {
    // The distinction `ensureRampConnection` refuses on: `POST /accounting/connection`
    // RETURNS THE INCUMBENT when the single seat is taken, so a provider-mode
    // install stored another system's connection id as its own and would later
    // have pushed masters into it — and deleted it on uninstall.
    expect(isCarbonConnection({ remote_provider_name: "Rillet" })).toBe(false);
    expect(isCarbonConnection({ remote_provider_name: "NetSuite" })).toBe(
      false
    );
    expect(isCarbonConnection({})).toBe(false);
    expect(isCarbonConnection({ remote_provider_name: null })).toBe(false);
  });
});

describe("rampAccountingIntegration", () => {
  it.each([
    ["QuickBooks", "quickbooks"],
    ["QuickBooks Online", "quickbooks"],
    ["XERO", "xero"]
  ])("is %s's integration %s", (holder, integration) => {
    expect(rampAccountingIntegration(holder, integration)).toBe(integration);
  });

  it("is none when another system holds the connection", () => {
    expect(rampAccountingIntegration("Xero", "quickbooks")).toBeUndefined();
    expect(rampAccountingIntegration("Carbon", "quickbooks")).toBeUndefined();
  });

  it("keeps the integration of an install that has not read the holder", () => {
    expect(rampAccountingIntegration(undefined, "quickbooks")).toBe(
      "quickbooks"
    );
    expect(rampAccountingIntegration("", "quickbooks")).toBe("quickbooks");
  });
});
