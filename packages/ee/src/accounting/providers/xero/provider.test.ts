// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SYNC_CONFIG } from "../../core/models";
import { buildXeroSyncConfig, toXeroTaxRateOptions } from "./provider";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("buildXeroSyncConfig — payment force-enable (two-way)", () => {
  it("force-enables `payment` as two-way even when the stored config disables it", () => {
    // DEFAULT_SYNC_CONFIG ships `payment` disabled — the provider must override
    // it so two-way payment sync (Phase G push + inbound pull) works as soon as the
    // integration connects.
    expect(DEFAULT_SYNC_CONFIG.entities.payment.enabled).toBe(false);

    const stored = structuredClone(DEFAULT_SYNC_CONFIG);
    stored.entities.payment = {
      enabled: false,
      direction: "two-way",
      owner: "carbon"
    };

    expect(buildXeroSyncConfig(stored).entities.payment).toEqual({
      enabled: true,
      direction: "two-way",
      owner: "accounting"
    });
  });
});

describe("buildXeroSyncConfig — Carbon-owned master + documents", () => {
  it.each(["customer", "vendor", "item", "invoice", "bill"] as const)(
    "forces `%s` to push-only + owner carbon regardless of the stored config",
    (entityType) => {
      const stored = structuredClone(DEFAULT_SYNC_CONFIG);
      // Pretend the company had previously set this entity accounting-owned
      // two-way (the old Source of Truth default) — the force must override it.
      stored.entities[entityType] = {
        enabled: true,
        direction: "two-way",
        owner: "accounting"
      };

      expect(buildXeroSyncConfig(stored).entities[entityType]).toEqual({
        enabled: true,
        direction: "push-to-accounting",
        owner: "carbon"
      });
    }
  );
});

describe("XeroProvider tax rates", () => {
  const OUTPUT2 = {
    Name: "20% (VAT on Income)",
    TaxType: "OUTPUT2",
    ReportTaxType: "OUTPUT",
    Status: "ACTIVE" as const,
    EffectiveRate: 20,
    CanApplyToRevenue: true,
    CanApplyToExpenses: false
  };
  const INPUT2 = {
    Name: "20% (VAT on Expenses)",
    TaxType: "INPUT2",
    ReportTaxType: "INPUT",
    Status: "ACTIVE" as const,
    EffectiveRate: 20,
    CanApplyToRevenue: false,
    CanApplyToExpenses: true
  };

  it("offers a revenue rate for sales and an expense rate for purchases", () => {
    expect(toXeroTaxRateOptions([OUTPUT2, INPUT2])).toMatchObject([
      {
        id: "OUTPUT2",
        name: "20% (VAT on Income)",
        rate: 0.2,
        direction: "sales"
      },
      {
        id: "INPUT2",
        name: "20% (VAT on Expenses)",
        rate: 0.2,
        direction: "purchase"
      }
    ]);
  });

  it("carries ReportTaxType and the account classes the rate applies to", () => {
    const [option] = toXeroTaxRateOptions([
      {
        ...INPUT2,
        ReportTaxType: "INPUT",
        CanApplyToAssets: true,
        CanApplyToLiabilities: false
      }
    ]);
    expect(option).toMatchObject({
      reportTaxType: "INPUT",
      canApplyTo: { asset: true, liability: false, expense: true }
    });
  });
});
