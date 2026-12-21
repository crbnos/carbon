// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { RampIntegrationMetadata } from "@carbon/ee/ramp.server";
import { describe, expect, it } from "vitest";
import {
  isRampEntityInScope,
  isRampInboundFamilyEnabled,
  type RampInboundFamily,
  rampEntityQuery
} from "./ramp-sync-policy";

const sync: RampIntegrationMetadata["sync"] = {
  pullTransactions: true,
  pullBills: false,
  pullReimbursements: true,
  pushPurchaseOrders: true,
  pushInvoices: true,
  pullOrderBills: false,
  pushBillAdjustments: false,
  pullPaidBills: false,
  pullVendors: false,
  pullOrderCardReceipts: false,
  pushInvoiceFiles: false,
  pushPurchaseOrderFiles: false
};

/** Metadata carrying a mode and a toggle set. */
function meta(
  syncMode: RampIntegrationMetadata["syncMode"],
  overrides: Partial<RampIntegrationMetadata["sync"]> = {}
): Pick<RampIntegrationMetadata, "syncMode" | "sync"> {
  return { syncMode, sync: { ...sync, ...overrides } };
}

const ALL_FAMILIES: RampInboundFamily[] = [
  "transactions",
  "transfers",
  "cashbacks",
  "bills",
  "billPayments",
  "reimbursements",
  "repayments",
  "vendors",
  "receipts"
];

describe("install mode is a ceiling over the toggles", () => {
  it("pulls ONLY bill payments in push-only until a push-only switch is turned on", () => {
    // Every seat-holder toggle forced ON: the mode must still refuse the rest.
    // If one of them could widen this, a settings save would silently re-enable
    // an inbound pull whose OAuth scope the install never requested, and for AP
    // that recreates the double-count.
    const allOn = meta("push-only", {
      pullTransactions: true,
      pullBills: true,
      pullReimbursements: true
    });

    for (const family of ALL_FAMILIES) {
      expect(
        isRampInboundFamilyEnabled(family, allOn),
        `push-only must ${family === "billPayments" ? "allow" : "refuse"} ${family}`
      ).toBe(family === "billPayments");
    }
  });

  it("adds order bills and vendors in push-only, each with its own switch", () => {
    const orderBills = meta("push-only", { pullOrderBills: true });
    expect(isRampInboundFamilyEnabled("bills", orderBills)).toBe(true);
    expect(isRampInboundFamilyEnabled("vendors", orderBills)).toBe(false);

    const vendors = meta("push-only", { pullVendors: true });
    expect(isRampInboundFamilyEnabled("bills", vendors)).toBe(false);
    expect(isRampInboundFamilyEnabled("vendors", vendors)).toBe(true);
  });

  // Receipts are files only: the card charge stays the other system's to post.
  it("reads card receipts in push-only only with their own switch on", () => {
    expect(isRampInboundFamilyEnabled("receipts", meta("push-only"))).toBe(
      false
    );
    expect(
      isRampInboundFamilyEnabled(
        "receipts",
        meta("push-only", { pullOrderBills: true, pullVendors: true })
      )
    ).toBe(false);
    const receipts = meta("push-only", { pullOrderCardReceipts: true });
    expect(isRampInboundFamilyEnabled("receipts", receipts)).toBe(true);
    expect(isRampInboundFamilyEnabled("transactions", receipts)).toBe(false);
  });

  it("never pulls what the other system posts, even with every switch on", () => {
    const everything = meta("push-only", {
      pullTransactions: true,
      pullReimbursements: true,
      pullOrderBills: true,
      pushBillAdjustments: true,
      pullPaidBills: true,
      pullVendors: true
    });
    for (const family of [
      "transactions",
      "transfers",
      "cashbacks",
      "reimbursements",
      "repayments"
    ] as const) {
      expect(isRampInboundFamilyEnabled(family, everything)).toBe(false);
    }
  });

  it("ignores the push-only switches in provider mode", () => {
    const providerMode = meta("provider", {
      pullOrderBills: true,
      pullVendors: true,
      pullOrderCardReceipts: true
    });
    expect(isRampInboundFamilyEnabled("bills", providerMode)).toBe(false);
    expect(isRampInboundFamilyEnabled("vendors", providerMode)).toBe(false);
    expect(isRampInboundFamilyEnabled("receipts", providerMode)).toBe(false);
  });

  it("still lets the toggle narrow inside the push-only ceiling", () => {
    // The ceiling is a maximum, not an override — turning bills off must still
    // stop bill payments.
    expect(
      isRampInboundFamilyEnabled(
        "billPayments",
        meta("push-only", { pullBills: false })
      )
    ).toBe(false);
  });

  it("leaves provider mode exactly as it was", () => {
    const providerMode = meta("provider");
    expect(isRampInboundFamilyEnabled("transactions", providerMode)).toBe(true);
    expect(isRampInboundFamilyEnabled("bills", providerMode)).toBe(false);
    expect(isRampInboundFamilyEnabled("reimbursements", providerMode)).toBe(
      true
    );
  });

  it("treats an install with no stored mode as provider", () => {
    // Every install that predates modes. Resolving it any other way would
    // silently change what an existing customer's integration does.
    for (const family of ALL_FAMILIES) {
      expect(isRampInboundFamilyEnabled(family, meta(undefined))).toBe(
        isRampInboundFamilyEnabled(family, meta("provider"))
      );
    }
  });
});

describe("isRampInboundFamilyEnabled", () => {
  it.each<RampInboundFamily>(["transactions", "transfers", "cashbacks"])(
    "gates %s with pullTransactions",
    (family) => {
      expect(isRampInboundFamilyEnabled(family, meta("provider"))).toBe(true);
      expect(
        isRampInboundFamilyEnabled(
          family,
          meta("provider", { pullTransactions: false })
        )
      ).toBe(false);
    }
  );

  it.each<RampInboundFamily>(["bills", "billPayments"])(
    "gates %s with pullBills",
    (family) => {
      expect(isRampInboundFamilyEnabled(family, meta("provider"))).toBe(false);
      expect(
        isRampInboundFamilyEnabled(
          family,
          meta("provider", { pullBills: true })
        )
      ).toBe(true);
    }
  );

  it.each<RampInboundFamily>(["reimbursements", "repayments"])(
    "gates %s with pullReimbursements",
    (family) => {
      expect(isRampInboundFamilyEnabled(family, meta("provider"))).toBe(true);
      expect(
        isRampInboundFamilyEnabled(
          family,
          meta("provider", { pullReimbursements: false })
        )
      ).toBe(false);
    }
  );
});

describe("Ramp entity policy", () => {
  it("accepts only the configured entity and adds its query filter", () => {
    expect(isRampEntityInScope("entity-a", "entity-a")).toBe(true);
    expect(isRampEntityInScope("entity-a", "entity-b")).toBe(false);
    expect(isRampEntityInScope("entity-a", null)).toBe(false);
    expect(rampEntityQuery("entity-a")).toEqual({ entity_id: "entity-a" });
  });
});
