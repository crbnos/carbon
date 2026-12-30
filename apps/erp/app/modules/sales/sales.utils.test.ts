// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  TaxCodeInput,
  TaxComponentInput
} from "@carbon/database/tax-components";
import { parseDate } from "@internationalized/date";
import { describe, expect, it } from "vitest";
import {
  applyPriceRules,
  canDeleteRentalAgreement,
  contractBackBillingRefusal,
  configurationSurcharge,
  configuredQuoteBasePrice,
  contractInvoiceTotals,
  customerPortalEarliestExpiry,
  customerPortalExpired,
  customerPortalExpiresAt,
  customerPortalExpiryDate,
  customerPortalExpiryRefused,
  customerPortalRefusal,
  customerPortalServesFile,
  decideRecalcPricing,
  deliveryCheckRounds,
  getEffectiveDefaultMarkups,
  groupLinesBySchedule,
  holdsDeposit,
  isDeliveryAfterDueBy,
  isOpenGoodsLine,
  leaseCommencementPreview,
  leaseTermMonths,
  nextDeliveryDateRecord,
  planDeliverySchedule,
  plannedContractInvoices,
  previewLeaseClassification,
  priceListOverrideScopes,
  priceOverrideScopeError,
  readLeaseClassification,
  reconcileQuantityBreaks,
  type RentalInvoiceEditLine,
  rentalEquipmentStatus,
  rentalInvoiceValueEdits,
  rentalLineDocuments,
  repricedUnitPrice,
  resolveJobConfiguration,
  resolvePreservedQuoteLinePriceFields,
  saveIsCurrent,
  splitLineAmounts,
  toMatchedRule,
  untaxedContractInvoices,
  withBasePriceSource
} from "./sales.utils";
import type { MatchedRule } from "./types";

describe("resolvePreservedQuoteLinePriceFields", () => {
  it("falls back to column defaults for a brand-new row", () => {
    expect(resolvePreservedQuoteLinePriceFields({}, null)).toEqual({
      leadTime: 0,
      discountPercent: 0,
      shippingCost: 0,
      categoryMarkups: {},
      // A hand-set price with no declared source is manual, not system.
      priceSource: "manual"
    });
  });
});

describe("reconcileQuantityBreaks", () => {
  it("handles fractional quantities (the column is NUMERIC(16,5))", () => {
    expect(reconcileQuantityBreaks([0.5, 1.25], [1.25, 2.5])).toEqual({
      added: [2.5],
      removed: [0.5]
    });
  });
});

describe("getEffectiveDefaultMarkups", () => {
  it("returns {} when all category defaults are 0 (feature disabled)", () => {
    expect(
      getEffectiveDefaultMarkups({ laborCost: 0, materialCost: 0 })
    ).toEqual({});
  });
  it("returns the defaults unchanged when at least one is positive", () => {
    const d = { laborCost: 30, materialCost: 0 };
    expect(getEffectiveDefaultMarkups(d)).toEqual(d);
  });
});

describe("decideRecalcPricing", () => {
  it("preserves a manual row even when it has stale categoryMarkups", () => {
    expect(
      decideRecalcPricing(
        { priceSource: "manual", categoryMarkups: { laborCost: 20 } },
        { laborCost: 30 }
      )
    ).toEqual({ mode: "preserve" });
  });
  it("reprices a system row without markups from the effective defaults", () => {
    expect(
      decideRecalcPricing(
        { priceSource: "system", categoryMarkups: {} },
        { laborCost: 30 }
      )
    ).toEqual({ mode: "reprice", markups: { laborCost: 30 } });
  });
  it("treats a null priceSource as system (legacy safety)", () => {
    expect(
      decideRecalcPricing(
        { priceSource: null, categoryMarkups: { laborCost: 20 } },
        {}
      )
    ).toEqual({ mode: "reprice", markups: { laborCost: 20 } });
  });
});

describe("leaseTermMonths", () => {
  it("counts whole months with both ends inclusive", () => {
    // The same pins as post-rental-agreement's `wholeMonthsInTerm`.
    const cycle = "Calendar Month";
    expect(leaseTermMonths(cycle, "2027-01-01", "2029-12-31")).toBe(36);
    expect(leaseTermMonths(cycle, "2027-01-15", "2028-01-14")).toBe(12);
    expect(leaseTermMonths(cycle, "2026-01-15", "2026-02-14")).toBe(1);
    expect(leaseTermMonths(cycle, "2026-01-15", "2026-02-13")).toBe(0);
    expect(leaseTermMonths(cycle, "2026-01-31", "2026-02-27")).toBe(0);
  });
});

describe("previewLeaseClassification", () => {
  const agreement = {
    startDate: "2026-01-01",
    endDate: "2028-12-31",
    billingCycle: "Calendar Month" as const,
    billingTiming: "Arrears" as const,
    discountRate: 6,
    ownershipTransfers: false,
    specializedAsset: false,
    purchaseOptionAmount: 5000,
    purchaseOptionReasonablyCertain: true
  };
  const line = {
    rateUnit: "Month" as const,
    rate: 1000,
    fairValue: 38000,
    economicLifeMonths: 120,
    guaranteedResidualValue: 0,
    unguaranteedResidualValue: 0
  };
  const policy = { majorPartPercent: 75, substantiallyAllPercent: 90 };

  it("values a 28 Days line over whole 28-day periods at a scaled rate", () => {
    const record = previewLeaseClassification({
      agreement: { ...agreement, billingCycle: "28 Days" },
      line,
      policy,
      decimals: 2
    });
    // 1,096 days → 39 whole periods; 28 days bill one month (1,000).
    expect(record.periods).toBe(39);
    expect(record.payment).toBe(1000);
    expect(record.annualRate).toBeCloseTo((6 * 12 * 28) / 365, 5);
  });

  it("cannot price a rate that is not a number, and stays operating", () => {
    const record = previewLeaseClassification({
      agreement: { ...agreement, purchaseOptionReasonablyCertain: false },
      line: { ...line, rate: Number.NaN },
      policy,
      decimals: 2
    });
    expect(record.pv).toBeNull();
    expect(record.classification).toBe("Rental");
  });

  it("round-trips through the stored JSON shape", () => {
    const record = previewLeaseClassification({
      agreement,
      line,
      policy,
      decimals: 2
    });
    const { classification: _, ...stored } = record;
    expect(
      readLeaseClassification(JSON.parse(JSON.stringify(stored)), "Sale")
    ).toEqual(record);
    expect(readLeaseClassification(null, "Rental")).toBeNull();
  });
});

describe("leaseCommencementPreview", () => {
  it("balances: NI + (C − PVres) = PVpay + C", () => {
    const pv = {
      pvRent: 30000,
      pvPayments: 34000,
      pvResidual: 2000,
      netInvestment: 36000
    };
    const preview = leaseCommencementPreview(pv, 25000);
    expect(preview.costOfGoodsSold).toBe(23000);
    expect(preview.netInvestment + preview.costOfGoodsSold).toBe(
      preview.leaseRevenue + preview.carryingAmount
    );
    expect(preview.sellingProfit).toBe(11000);
  });
});

describe("configurationSurcharge", () => {
  it("prices a list option only when it is the chosen value", () => {
    const price = { key: "color", value: "Red", amount: 10 };
    expect(configurationSurcharge(price, { color: "Red" })).toBe(10);
    expect(configurationSurcharge(price, { color: "Blue" })).toBe(0);
  });

  it("prices a numeric parameter per unit of its value", () => {
    const price = { key: "length", value: null, amount: 0.5 };
    expect(configurationSurcharge(price, { length: 120 })).toBe(60);
    expect(configurationSurcharge(price, { length: "12" })).toBe(6);
  });

  it("adds nothing for a missing or non-numeric value", () => {
    const price = { key: "length", value: null, amount: 0.5 };
    expect(configurationSurcharge(price, {})).toBe(0);
    expect(configurationSurcharge(price, { length: "" })).toBe(0);
    expect(configurationSurcharge(price, { length: "abc" })).toBe(0);
  });
});

describe("applyPriceRules with configuration prices", () => {
  const rule = (overrides: Partial<MatchedRule>): MatchedRule => ({
    id: "pr1",
    name: "Rule",
    ruleType: "Markup",
    amountType: "Fixed",
    amount: 0,
    priority: 0,
    configurationPrices: [],
    ...overrides
  });

  it("adds surcharges to the starting price before the discount", () => {
    const { finalPrice, appendedTrace } = applyPriceRules(
      100,
      [
        rule({
          id: "options",
          ruleType: "Configuration",
          configurationPrices: [
            { key: "color", value: "Red", amount: 20 },
            { key: "length", value: null, amount: 1 }
          ]
        }),
        rule({
          id: "discount",
          ruleType: "Discount",
          amountType: "Percentage",
          amount: 0.1
        })
      ],
      { configuration: { color: "Red", length: 30 } }
    );
    // (100 + 20 + 30) × 0.9
    expect(finalPrice).toBeCloseTo(135);
    expect(appendedTrace.map((step) => step.step)).toEqual([
      "Configuration",
      "Configuration",
      "Discount"
    ]);
  });

  it("names a configuration step by its parameter label", () => {
    const { appendedTrace } = applyPriceRules(
      100,
      [
        rule({
          name: "Options",
          ruleType: "Configuration",
          configurationPrices: [
            { key: "a3", value: "Green", amount: 400, label: "Color" }
          ]
        })
      ],
      { configuration: { a3: "Green" } }
    );
    expect(appendedTrace[0]).toMatchObject({
      step: "Configuration",
      label: "Color",
      source: "Rule: Options (Color = Green)"
    });
  });

  it("only takes configuration prices from Configuration rules", () => {
    const { finalPrice } = applyPriceRules(
      100,
      [
        rule({
          ruleType: "Markup",
          configurationPrices: [{ key: "color", value: "Red", amount: 20 }]
        })
      ],
      { configuration: { color: "Red" } }
    );
    expect(finalPrice).toBe(100);
  });

  it("ignores configuration prices without a configuration", () => {
    const { finalPrice } = applyPriceRules(100, [
      rule({
        ruleType: "Configuration",
        configurationPrices: [{ key: "color", value: "Red", amount: 20 }]
      })
    ]);
    expect(finalPrice).toBe(100);
  });

  it("clamps a price driven negative by credits to zero", () => {
    const { finalPrice } = applyPriceRules(
      10,
      [
        rule({
          ruleType: "Configuration",
          configurationPrices: [{ key: "color", value: "Raw", amount: -25 }]
        })
      ],
      { configuration: { color: "Raw" } }
    );
    expect(finalPrice).toBe(0);
  });

  it("keeps configuration prices under an override that skips rules", () => {
    const { finalPrice, appendedTrace } = applyPriceRules(
      100,
      [
        rule({
          ruleType: "Configuration",
          configurationPrices: [{ key: "color", value: "Red", amount: 20 }]
        }),
        rule({ ruleType: "Discount", amountType: "Percentage", amount: 0.5 }),
        rule({ ruleType: "Markup", amountType: "Fixed", amount: 7 })
      ],
      { configuration: { color: "Red" }, configurationOnly: true }
    );
    expect(finalPrice).toBe(120);
    expect(appendedTrace.map((step) => step.step)).toEqual(["Configuration"]);
  });
});

describe("toMatchedRule", () => {
  const row = {
    id: "pr1",
    name: "Options",
    ruleType: "Configuration" as const,
    amountType: "Fixed" as const,
    amount: 0,
    priority: 0
  };

  it("keeps the well-formed configuration prices of a Configuration rule", () => {
    expect(
      toMatchedRule({
        ...row,
        configurationPrices: [
          { key: "color", value: "Red", amount: 10 },
          { key: "color", value: "Blue" },
          { key: "", value: null, amount: 1 },
          "junk"
        ]
      }).configurationPrices
    ).toEqual([{ key: "color", value: "Red", amount: 10 }]);
  });

  it("reads no configuration prices from any other rule type", () => {
    expect(
      toMatchedRule({
        ...row,
        ruleType: "Markup",
        configurationPrices: [{ key: "color", value: "Red", amount: 10 }]
      }).configurationPrices
    ).toEqual([]);
  });
});

describe("resolveJobConfiguration", () => {
  it("falls back to the quote line's configuration", () => {
    expect(resolveJobConfiguration(null, { color: "Red" })).toEqual({
      configuration: { color: "Red" },
      reconfigured: false
    });
  });

  it("flags an order line configured differently from its quote", () => {
    expect(
      resolveJobConfiguration({ color: "Blue" }, { color: "Red" })
    ).toEqual({ configuration: { color: "Blue" }, reconfigured: true });
  });

  it("flags an order line configured where the quote was not", () => {
    expect(resolveJobConfiguration({ color: "Blue" }, null)).toEqual({
      configuration: { color: "Blue" },
      reconfigured: true
    });
  });

  it("treats an unset parameter the same whether absent, null or blank", () => {
    expect(
      resolveJobConfiguration(
        { color: "Red", finish: "", coating: null },
        { color: "Red" }
      ).reconfigured
    ).toBe(false);
  });
});

describe("configuredQuoteBasePrice", () => {
  const configuration = { orbit_regime: "LEO" };
  const defaults = { materialCost: 20, laborCost: 30 };

  it("prices an unconfigured line cost-plus", () => {
    expect(
      configuredQuoteBasePrice({
        configuration: null,
        unitSalePrice: 1800000,
        categoryMarkups: null,
        defaultMarkups: {}
      })
    ).toBeNull();
    expect(
      configuredQuoteBasePrice({
        configuration: {},
        unitSalePrice: 1800000,
        categoryMarkups: null,
        defaultMarkups: {}
      })
    ).toBeNull();
  });

  it("prices cost-plus when the part has no sale price", () => {
    for (const unitSalePrice of [null, undefined, 0]) {
      expect(
        configuredQuoteBasePrice({
          configuration,
          unitSalePrice,
          categoryMarkups: null,
          defaultMarkups: {}
        })
      ).toBeNull();
    }
  });

  it("keeps the sale price for a row seeded with the company defaults", () => {
    expect(
      configuredQuoteBasePrice({
        configuration,
        unitSalePrice: 100,
        categoryMarkups: { ...defaults },
        defaultMarkups: defaults
      })
    ).toBe(100);
    expect(
      configuredQuoteBasePrice({
        configuration,
        unitSalePrice: 100,
        categoryMarkups: {},
        defaultMarkups: defaults
      })
    ).toBe(100);
  });

  it("prices cost-plus once someone chose a markup", () => {
    expect(
      configuredQuoteBasePrice({
        configuration,
        unitSalePrice: 100,
        categoryMarkups: { materialCost: 40, laborCost: 40 },
        defaultMarkups: defaults
      })
    ).toBeNull();
    // 0% Markup with no company defaults is still a choice (price at cost).
    expect(
      configuredQuoteBasePrice({
        configuration,
        unitSalePrice: 100,
        categoryMarkups: { materialCost: 0, laborCost: 0 },
        defaultMarkups: {}
      })
    ).toBeNull();
  });
});

describe("withBasePriceSource", () => {
  const trace = [
    { step: "Base Price", source: "Item Unit Sale Price", amount: 100 },
    { step: "Markup", source: "Rule: A", amount: 110, adjustment: 10 },
    { step: "Final Price", source: "Resolved", amount: 110 }
  ];

  it("names the base the row really started from", () => {
    expect(withBasePriceSource(trace, "Cost + Markup")).toEqual([
      { step: "Base Price", source: "Cost + Markup", amount: 100 },
      trace[1],
      trace[2]
    ]);
  });

  it("keeps the trace as resolved when there is no other base", () => {
    expect(withBasePriceSource(trace, null)).toBe(trace);
  });
});

describe("repricedUnitPrice", () => {
  const current = (amount: number) => [
    { step: "Base Price", source: "Cost + Markup", amount: 100 },
    { step: "Final Price", source: "Resolved", amount }
  ];

  it("is null for a manual price, which has no current calculation", () => {
    expect(repricedUnitPrice(null, 110, 2)).toBeNull();
  });

  it("is null when today's price rounds to the stored one", () => {
    expect(repricedUnitPrice(current(110.004), 110, 2)).toBeNull();
  });

  it("is today's price at the line's precision when it differs", () => {
    expect(repricedUnitPrice(current(104.5678), 110, 2)).toBe(104.57);
    expect(repricedUnitPrice(current(104.5678), 110, 4)).toBe(104.5678);
  });
});

describe("canDeleteRentalAgreement", () => {
  const activatedAt = "2026-08-07T00:00:00Z";

  it("allows a Draft, and a Cancelled one never activated or with no unit left", () => {
    expect(
      canDeleteRentalAgreement({
        status: "Draft",
        activatedAt: null,
        lineCount: 2
      })
    ).toBe(true);
    expect(
      canDeleteRentalAgreement({
        status: "Cancelled",
        activatedAt: null,
        lineCount: 2
      })
    ).toBe(true);
    expect(
      canDeleteRentalAgreement({
        status: "Cancelled",
        activatedAt,
        lineCount: 0
      })
    ).toBe(true);
  });

  it("keeps a cancelled agreement that still has a unit, and every live or closed one", () => {
    expect(
      canDeleteRentalAgreement({
        status: "Cancelled",
        activatedAt,
        lineCount: 1
      })
    ).toBe(false);
    for (const status of ["Active", "Closed"] as const) {
      expect(
        canDeleteRentalAgreement({ status, activatedAt, lineCount: 0 })
      ).toBe(false);
    }
  });
});

describe("holdsDeposit", () => {
  it("counts every payment but a voided one", () => {
    expect(holdsDeposit([])).toBe(false);
    expect(holdsDeposit([{ status: "Voided" }])).toBe(false);
    expect(holdsDeposit([{ status: "Voided" }, { status: "Draft" }])).toBe(
      true
    );
    expect(holdsDeposit([{ status: "Posted" }])).toBe(true);
  });
});

describe("rentalEquipmentStatus", () => {
  const lines = (
    ...statuses: ("Pending" | "On Rent" | "Returned" | "Sold")[]
  ) => statuses.map((status) => ({ status }));

  it("has no status without units", () => {
    expect(rentalEquipmentStatus([])).toBeNull();
  });

  it("is To Deliver while every unit is in the yard", () => {
    expect(rentalEquipmentStatus(lines("Pending", "Pending"))).toBe(
      "To Deliver"
    );
  });

  it("is Partially Delivered while any unit is still to deliver", () => {
    expect(rentalEquipmentStatus(lines("Pending", "On Rent"))).toBe(
      "Partially Delivered"
    );
    expect(rentalEquipmentStatus(lines("Pending", "Returned"))).toBe(
      "Partially Delivered"
    );
  });

  it("is On Rent when every unit is out", () => {
    expect(rentalEquipmentStatus(lines("On Rent", "On Rent"))).toBe("On Rent");
  });

  it("is Partially Returned when some units are back", () => {
    expect(rentalEquipmentStatus(lines("On Rent", "Returned"))).toBe(
      "Partially Returned"
    );
    expect(rentalEquipmentStatus(lines("On Rent", "Sold"))).toBe(
      "Partially Returned"
    );
  });

  it("is Returned when every unit is back or sold", () => {
    expect(rentalEquipmentStatus(lines("Returned", "Sold"))).toBe("Returned");
  });
});

describe("rentalLineDocuments", () => {
  const shipment = (
    status: string,
    lines: { rentalAgreementLineId: string | null; shipped: boolean }[]
  ) => ({
    id: `shp-${status}`,
    shipmentId: `SHP-${status}`,
    status,
    shipmentFixedAssetLine: lines
  });

  it("finds the Posted shipment that delivered the unit", () => {
    const result = rentalLineDocuments(
      "ral1",
      [shipment("Posted", [{ rentalAgreementLineId: "ral1", shipped: true }])],
      []
    );
    expect(result.shipment).toEqual({
      id: "shp-Posted",
      shipmentId: "SHP-Posted"
    });
    expect(result.receipt).toBeNull();
  });

  it("ignores a Draft shipment", () => {
    const result = rentalLineDocuments(
      "ral1",
      [shipment("Draft", [{ rentalAgreementLineId: "ral1", shipped: true }])],
      []
    );
    expect(result.shipment).toBeNull();
  });
});

describe("priceOverrideScopeError", () => {
  it("refuses an override with no scope", () => {
    expect(priceOverrideScopeError({})).toBe(
      "Choose a customer, a customer type, or All Customers"
    );
  });

  it("refuses All Customers together with a customer or a type", () => {
    const message = "All Customers cannot also name a customer or type";
    expect(
      priceOverrideScopeError({ allCustomers: true, customerId: "c" })
    ).toBe(message);
    expect(
      priceOverrideScopeError({ allCustomers: true, customerTypeId: "t" })
    ).toBe(message);
  });

  it("refuses a customer together with a type", () => {
    expect(
      priceOverrideScopeError({ customerId: "c", customerTypeId: "t" })
    ).toBe("Cannot set both Customer and Customer Type");
  });

  it("accepts exactly one scope", () => {
    expect(priceOverrideScopeError({ customerId: "c" })).toBeNull();
    expect(priceOverrideScopeError({ customerTypeId: "t" })).toBeNull();
    expect(priceOverrideScopeError({ allCustomers: true })).toBeNull();
  });
});

describe("priceListOverrideScopes", () => {
  it("lists a customer's own, its type's and the all-customers overrides", () => {
    expect(priceListOverrideScopes({ customerId: "c" }, "t")).toEqual([
      { customerId: "c" },
      { customerTypeId: "t" },
      { allCustomers: true }
    ]);
  });

  it("skips the type of a customer that has none", () => {
    expect(priceListOverrideScopes({ customerId: "c" }, null)).toEqual([
      { customerId: "c" },
      { allCustomers: true }
    ]);
  });

  it("lists a type's own and the all-customers overrides", () => {
    expect(priceListOverrideScopes({ customerTypeId: "t" }, null)).toEqual([
      { customerTypeId: "t" },
      { allCustomers: true }
    ]);
  });

  it("lists only the all-customers overrides for All Customers", () => {
    expect(priceListOverrideScopes({ allCustomers: true }, null)).toEqual([
      { allCustomers: true }
    ]);
  });

  it("lists nothing without a scope", () => {
    expect(priceListOverrideScopes({}, null)).toEqual([]);
  });
});

describe("customerPortalServesFile", () => {
  it.each([
    ["co/job/op/step/abc/photo.png", true],
    ["co/job/op/step/abc/PHOTO.JPEG", true],
    ["co/job/op/step/abc/scan.heic", true],
    ["co/job/op/step/abc/report.pdf", true],
    // CAD and drawings can be export-controlled.
    ["co/job/op/step/abc/housing.step", false],
    ["co/job/op/step/abc/housing.stl", false],
    ["co/job/op/step/abc/layout.dwg", false],
    ["co/job/op/step/abc/layout.dxf", false],
    ["co/job/op/step/abc/model.glb", false],
    // An SVG can carry script and is served from the app's origin.
    ["co/job/op/step/abc/logo.svg", false],
    ["co/job/op/step/abc/clip.mp4", false],
    ["co/job/op/step/abc/noextension", false]
  ])("%s → %s", (path, expected) => {
    expect(customerPortalServesFile(path)).toBe(expected);
  });
});

describe("customer portal expiry", () => {
  it("expires at the start of the chosen day in the company's timezone", () => {
    expect(customerPortalExpiresAt("2026-12-01", "America/New_York")).toBe(
      "2026-12-01T05:00:00.000Z"
    );
    expect(customerPortalExpiresAt("2026-12-01", "UTC")).toBe(
      "2026-12-01T00:00:00.000Z"
    );
  });

  it("stores no expiry for a blank date", () => {
    expect(customerPortalExpiresAt(undefined, "UTC")).toBeNull();
    expect(customerPortalExpiresAt("", "UTC")).toBeNull();
  });

  it("reads the stored instant back as the same day", () => {
    // Postgres returns timestamptz with an offset, not "Z".
    expect(
      customerPortalExpiryDate("2026-12-01T05:00:00+00:00", "America/New_York")
    ).toBe("2026-12-01");
    expect(customerPortalExpiryDate(null, "UTC")).toBeUndefined();
  });

  it.each([
    [null, false],
    ["2026-12-01T05:00:00+00:00", false],
    ["2026-11-30T05:00:00+00:00", true],
    // The expiry instant itself is expired.
    ["2026-11-30T12:00:00+00:00", true]
  ])("%s expired at 2026-11-30T12:00Z → %s", (expiresAt, expected) => {
    expect(customerPortalExpired(expiresAt, "2026-11-30T12:00:00.000Z")).toBe(
      expected
    );
  });
});

describe("customerPortalRefusal", () => {
  const now = "2026-11-30T12:00:00.000Z";
  const base = (
    overrides: Partial<Parameters<typeof customerPortalRefusal>[0]> = {}
  ) => ({ expiresAt: null, ...overrides });

  it("lets an open portal through", () => {
    expect(customerPortalRefusal(base(), now)).toBeNull();
  });

  it("refuses a portal whose expiry has passed", () => {
    expect(
      customerPortalRefusal(
        base({ expiresAt: "2026-11-30T05:00:00+00:00" }),
        now
      )
    ).toBe("expired");
  });
});

describe("customerPortalExpiryRefused", () => {
  const now = "2026-11-30T12:00:00.000Z";

  it.each([
    // [new expiry, stored expiry, refused]
    [null, null, false],
    ["2026-12-01T06:00:00.000Z", null, false],
    ["2026-11-30T06:00:00.000Z", null, true],
    // Saving an expired portal without touching its date is allowed.
    ["2026-11-01T05:00:00.000Z", "2026-11-01T05:00:00+00:00", false],
    ["2026-10-01T05:00:00.000Z", "2026-11-01T05:00:00+00:00", true]
  ])("%s over %s → %s", (next, stored, refused) => {
    expect(customerPortalExpiryRefused(next, stored, now)).toBe(refused);
  });
});

describe("customerPortalEarliestExpiry", () => {
  it.each([
    // [company today, stored Expires On, earliest pickable day]
    ["2026-11-05", undefined, "2026-11-06"],
    ["2026-12-31", undefined, "2027-01-01"],
    // A later stored date changes nothing.
    ["2026-11-05", "2026-12-01", "2026-11-06"],
    // An expired portal can keep its own date when edited.
    ["2026-11-05", "2026-10-01", "2026-10-01"]
  ])("today %s, stored %s → %s", (today, stored, earliest) => {
    expect(customerPortalEarliestExpiry(today, stored)).toBe(earliest);
  });
});

describe("deliveryCheckRounds", () => {
  const check = (key: string, itemId: string, locationId = "loc_1") => ({
    key,
    itemId,
    locationId
  });

  it("puts each quantity break of one item and location in its own round", () => {
    expect(
      deliveryCheckRounds([
        check("a:10", "item_a"),
        check("a:50", "item_a"),
        check("b:5", "item_b"),
        check("a:100", "item_a")
      ])
    ).toEqual([
      [check("a:10", "item_a"), check("b:5", "item_b")],
      [check("a:50", "item_a")],
      [check("a:100", "item_a")]
    ]);
  });
});

describe("nextDeliveryDateRecord", () => {
  const NOW = "2026-11-16T10:00:00Z";
  const kept = {
    deliveryDateStatus: "Missed" as const,
    deliveryDateOverriddenBy: "user_a"
  };
  const missed = {
    status: "Missed" as const,
    constraint: "Lead Time" as const,
    earliestDate: "2026-12-08"
  };

  it("writes nothing for a line that was never checked and still is not", () => {
    expect(
      nextDeliveryDateRecord({
        stored: null,
        result: null,
        save: null,
        now: NOW
      })
    ).toEqual({ columns: {}, keptNow: false });
  });

  it("clears the result but keeps who kept the date when the line stops being checked", () => {
    expect(
      nextDeliveryDateRecord({
        stored: kept,
        result: null,
        save: { userId: "user_b", changed: false },
        now: NOW
      })
    ).toEqual({
      columns: {
        deliveryDateStatus: null,
        deliveryDateConstraint: null,
        earliestDeliveryDate: null,
        deliveryDateCheckedAt: null
      },
      keptNow: false
    });
  });

  it("records the first user who keeps a failing date", () => {
    expect(
      nextDeliveryDateRecord({
        stored: null,
        result: missed,
        save: { userId: "user_a", changed: true },
        now: NOW
      })
    ).toEqual({
      columns: {
        deliveryDateStatus: "Missed",
        deliveryDateConstraint: "Lead Time",
        earliestDeliveryDate: "2026-12-08",
        deliveryDateCheckedAt: NOW,
        deliveryDateOverriddenBy: "user_a",
        deliveryDateOverriddenAt: NOW
      },
      keptNow: true
    });
  });

  it("keeps the record when another user saves the line without changing date or quantity", () => {
    expect(
      nextDeliveryDateRecord({
        stored: kept,
        result: missed,
        save: { userId: "user_b", changed: false },
        now: NOW
      })
    ).toEqual({
      columns: {
        deliveryDateStatus: "Missed",
        deliveryDateConstraint: "Lead Time",
        earliestDeliveryDate: "2026-12-08",
        deliveryDateCheckedAt: NOW
      },
      keptNow: false
    });
  });

  it("records a new keep when the promised date or quantity changed", () => {
    expect(
      nextDeliveryDateRecord({
        stored: kept,
        result: missed,
        save: { userId: "user_b", changed: true },
        now: NOW
      })
    ).toMatchObject({
      columns: { deliveryDateOverriddenBy: "user_b" },
      keptNow: true
    });
  });

  it("clears who kept the date once a save passes", () => {
    expect(
      nextDeliveryDateRecord({
        stored: kept,
        result: { status: "Met", constraint: null, earliestDate: null },
        save: { userId: "user_b", changed: true },
        now: NOW
      }).columns
    ).toMatchObject({
      deliveryDateStatus: "Met",
      deliveryDateOverriddenBy: null,
      deliveryDateOverriddenAt: null
    });
  });

  it("never records a keep without a user's save, as on a quote conversion", () => {
    const next = nextDeliveryDateRecord({
      stored: null,
      result: missed,
      save: null,
      now: NOW
    });
    expect(next.keptNow).toBe(false);
    expect(next.columns).not.toHaveProperty("deliveryDateOverriddenBy");
  });

  it("marks a line whose capacity check still runs as pending, keeping the record", () => {
    expect(
      nextDeliveryDateRecord({
        stored: kept,
        result: { status: "Pending", constraint: null, earliestDate: null },
        save: { userId: "user_b", changed: true },
        now: NOW
      })
    ).toEqual({
      columns: {
        deliveryDateStatus: "Pending",
        deliveryDateConstraint: null,
        earliestDeliveryDate: null,
        deliveryDateCheckedAt: null
      },
      keptNow: false
    });
  });
});

describe("saveIsCurrent", () => {
  // The line as the background check reads it (Kysely: DATE as a string,
  // NUMERIC as a string).
  const row = { promisedDate: "2026-11-25", saleQuantity: "2" };

  it("applies a save the line still holds", () => {
    expect(
      saveIsCurrent(row, { promisedDate: "2026-11-25", saleQuantity: 2 })
    ).toBe(true);
  });

  it("drops a save whose quantity a later save changed", () => {
    expect(
      saveIsCurrent(row, { promisedDate: "2026-11-25", saleQuantity: 100 })
    ).toBe(false);
  });

  it("matches a line with no promised date", () => {
    expect(
      saveIsCurrent(
        { promisedDate: null, saleQuantity: "2" },
        { promisedDate: null, saleQuantity: 2 }
      )
    ).toBe(true);
  });

  it("applies an event sent without the saved values", () => {
    expect(saveIsCurrent(row, {})).toBe(true);
  });
});

describe("contractInvoiceTotals", () => {
  const component = (
    overrides: Partial<TaxComponentInput>
  ): TaxComponentInput => ({
    id: "component",
    name: "VAT",
    taxAuthorityId: null,
    taxPercent: 0.1,
    recoverablePercent: 1,
    sequence: 1,
    isCompound: false,
    taxReceivedAccountId: null,
    taxPaidAccountId: null,
    effectiveDate: null,
    expirationDate: null,
    ...overrides
  });
  // 10% throughout, plus 5% from 1 February.
  const vat: TaxCodeInput = {
    id: "vat",
    calculationType: "Normal",
    taxesShipping: false,
    components: [
      component({ id: "state" }),
      component({
        id: "city",
        taxPercent: 0.05,
        sequence: 2,
        effectiveDate: "2026-02-01"
      })
    ]
  };
  const reverseCharge: TaxCodeInput = {
    id: "reverse",
    calculationType: "Reverse Charge",
    taxesShipping: false,
    components: [component({ id: "eu", taxPercent: 0.2 })]
  };
  const taxCodes = new Map([
    [vat.id, vat],
    [reverseCharge.id, reverseCharge]
  ]);
  const line = (id: string, taxCodeId: string | null, taxPercent: number) => ({
    id,
    quantity: 2,
    discountPercent: 0.1,
    taxCodeId,
    taxPercent
  });
  const invoice = (invoiceDate: string, lineIds: string[]) => ({
    invoiceDate,
    // 2 × 50 at 10% off = 90 per row.
    rows: lineIds.map((lineId) => ({ lineId, unitPrice: 50, amount: 90 }))
  });

  it("taxes a coded line at its code's rate on the invoice date, not its stored percent", () => {
    expect(
      contractInvoiceTotals({
        invoices: [
          invoice("2026-01-01", ["coded"]),
          invoice("2026-02-01", ["coded"])
        ],
        lines: [line("coded", "vat", 0.02)],
        taxCodes,
        today: "2026-01-01"
      })
    ).toEqual([
      {
        invoiceDate: "2026-01-01",
        net: 90,
        tax: 9,
        taxPercents: { coded: 0.1 }
      },
      {
        invoiceDate: "2026-02-01",
        net: 90,
        tax: 13.5,
        taxPercents: { coded: 0.15 }
      }
    ]);
  });

  it("taxes an invoice whose date has passed on today's rate, the day the run drafts it", () => {
    expect(
      contractInvoiceTotals({
        invoices: [invoice("2026-01-01", ["coded"])],
        lines: [line("coded", "vat", 0.1)],
        taxCodes,
        today: "2026-03-01"
      })[0]!.tax
    ).toBe(13.5);
  });
});

describe("plannedContractInvoices", () => {
  const stored = [
    {
      status: "Invoiced",
      invoiceDate: "2026-01-01",
      customerContractInvoiceLine: [
        { customerContractLineId: "l1", unitPrice: "100", amount: "100" }
      ]
    },
    {
      status: "Planned",
      invoiceDate: "2026-02-01",
      customerContractInvoiceLine: [
        { customerContractLineId: "l1", unitPrice: "100", amount: "90" }
      ]
    },
    {
      status: "Billed Externally",
      invoiceDate: "2025-12-01",
      customerContractInvoiceLine: []
    }
  ];

  it("reads the live schedule of an unedited Draft instead of the stored one", () => {
    expect(
      plannedContractInvoices({
        computedSchedule: [
          {
            status: "Planned",
            invoiceDate: "2026-03-01",
            rows: [{ lineId: "l2", unitPrice: 50, amount: 50 }]
          },
          { status: "Billed Externally", invoiceDate: "2026-01-01", rows: [] }
        ],
        invoices: stored
      })
    ).toEqual([
      {
        invoiceDate: "2026-03-01",
        rows: [{ lineId: "l2", unitPrice: 50, amount: 50 }]
      }
    ]);
  });
});

describe("untaxedContractInvoices", () => {
  it("sums each Planned invoice's row amounts, with no tax", () => {
    expect(
      untaxedContractInvoices({
        computedSchedule: null,
        invoices: [
          {
            status: "Planned",
            invoiceDate: "2026-02-01",
            customerContractInvoiceLine: [
              { customerContractLineId: "l1", unitPrice: "100", amount: "90" },
              {
                customerContractLineId: "l2",
                unitPrice: "10.1",
                amount: "10.1"
              }
            ]
          },
          {
            status: "Invoiced",
            invoiceDate: "2026-01-01",
            customerContractInvoiceLine: [
              { customerContractLineId: "l1", unitPrice: "100", amount: "100" }
            ]
          }
        ]
      })
    ).toEqual([{ invoiceDate: "2026-02-01", net: 100.1 }]);
  });
});

describe("rentalInvoiceValueEdits", () => {
  const WORDING = { "line.description": "Monthly rental, includes servicing" };
  const NOV_PERIOD = "Nov 1, 2026 – Nov 30, 2026 · 30 days · Month rate";
  const DEC_PERIOD = "Dec 1, 2026 – Dec 31, 2026 · 31 days · Month rate";

  const line = (
    overrides: Partial<RentalInvoiceEditLine> = {}
  ): RentalInvoiceEditLine => ({
    id: "inv-line-1",
    rentalAgreementLineId: "unitA",
    rentalLineType: "Rent",
    periodText: NOV_PERIOD,
    ...overrides
  });

  // The agreement keys its wording by unit; each invoice prints it on every rent line of that unit.
  it("puts Unit A's wording on each of its rent lines, with each line's own period below and the unit not repeated", () => {
    expect(
      rentalInvoiceValueEdits({ rows: { "line:unitA": WORDING } }, [
        line({ id: "inv-line-1", periodText: NOV_PERIOD }),
        line({ id: "inv-line-2", periodText: DEC_PERIOD })
      ])
    ).toEqual({
      rows: {
        "line:inv-line-1": { ...WORDING, "line.details": NOV_PERIOD },
        "line:inv-line-2": { ...WORDING, "line.details": DEC_PERIOD }
      }
    });
  });

  // The editor offers every row value; the invoice must print each one it saved.
  it("copies every value saved on Unit A's row, not only its wording", () => {
    const saved = { ...WORDING, "line.customerPartId": "CUST-01" };
    expect(
      rentalInvoiceValueEdits({ rows: { "line:unitA": saved } }, [line()])
    ).toEqual({
      rows: { "line:inv-line-1": { ...saved, "line.details": NOV_PERIOD } }
    });
  });

  it("copies a row with no changed wording as saved, without the period", () => {
    const saved = { "line.customerPartId": "CUST-01" };
    expect(
      rentalInvoiceValueEdits({ rows: { "line:unitA": saved } }, [line()])
    ).toEqual({ rows: { "line:inv-line-1": saved } });
  });

  it("keeps the Line Details the user set in place of the period", () => {
    const saved = { ...WORDING, "line.details": "Site 4" };
    expect(
      rentalInvoiceValueEdits({ rows: { "line:unitA": saved } }, [line()])
    ).toEqual({ rows: { "line:inv-line-1": saved } });
  });

  it("prints no details under a line with no period, such as a unit's name alone", () => {
    expect(
      rentalInvoiceValueEdits({ rows: { "line:unitA": WORDING } }, [
        line({ periodText: null })
      ])
    ).toEqual({ rows: { "line:inv-line-1": WORDING } });
  });

  it("gives a unit with no saved row nothing", () => {
    expect(
      rentalInvoiceValueEdits({ rows: { "line:unitA": WORDING } }, [
        line({ rentalAgreementLineId: "unitB" })
      ])
    ).toEqual({ rows: {} });
  });

  it("gives a charge line nothing, even on a unit with a saved row", () => {
    expect(
      rentalInvoiceValueEdits({ rows: { "line:unitA": WORDING } }, [
        line({ rentalLineType: "Charge" })
      ])
    ).toEqual({ rows: {} });
  });

  // Each drafted invoice has its own dates; a saved date would print on every one.
  it("drops the Issue Date and Due Date, keeping the document's other values", () => {
    expect(
      rentalInvoiceValueEdits(
        {
          document: {
            "invoice.dateIssued": "Nov 1, 2026",
            "invoice.dateDue": "On receipt",
            "invoice.customerReference": "PO 77"
          }
        },
        [line()]
      )
    ).toEqual({
      document: { "invoice.customerReference": "PO 77" },
      rows: {}
    });
  });

  it("writes no rows when the agreement has no value edits", () => {
    expect(rentalInvoiceValueEdits(undefined, [line()])).toEqual({ rows: {} });
  });
});

describe("contractBackBillingRefusal", () => {
  const today = "2026-12-17";

  it("refuses a start two years back that would invoice every month since", () => {
    expect(
      contractBackBillingRefusal({
        startDate: "2024-01-01",
        billedThrough: null,
        today
      })
    ).toContain("from 2024-01-01");
  });

  it("allows a start exactly a year back, and refuses one day earlier", () => {
    expect(
      contractBackBillingRefusal({
        startDate: "2025-12-17",
        billedThrough: null,
        today
      })
    ).toBeNull();
    expect(
      contractBackBillingRefusal({
        startDate: "2025-12-16",
        billedThrough: null,
        today
      })
    ).toContain("from 2025-12-16");
  });

  it("counts from the day after Billed Through for a contract invoiced elsewhere", () => {
    expect(
      contractBackBillingRefusal({
        startDate: "2024-01-01",
        billedThrough: "2026-11-30",
        today
      })
    ).toBeNull();
  });
});

describe("planDeliverySchedule", () => {
  const NO_HOLIDAYS: ReadonlySet<string> = new Set();
  const base = (
    overrides: Partial<Parameters<typeof planDeliverySchedule>[0]> = {}
  ): Parameters<typeof planDeliverySchedule>[0] => ({
    firstDate: "2027-01-04",
    frequency: "Week",
    end: { count: 2 },
    totalQuantity: 10,
    holidays: NO_HOLIDAYS,
    ...overrides
  });
  // A row that did not move: its date is its calculated date.
  const row = (date: string, quantity: number, calculatedDate = date) => ({
    date,
    calculatedDate,
    quantity
  });

  it("spreads a whole total evenly, the first deliveries carrying the remainder", () => {
    // 1,000 = 13 × 76 + 12: the first 12 deliveries carry one more.
    const mondays = [
      "2027-01-04",
      "2027-01-11",
      "2027-01-18",
      "2027-01-25",
      "2027-02-01",
      "2027-02-08",
      "2027-02-15",
      "2027-02-22",
      "2027-03-01",
      "2027-03-08",
      "2027-03-15",
      "2027-03-22",
      "2027-03-29"
    ];
    expect(
      planDeliverySchedule(base({ end: { count: 13 }, totalQuantity: 1000 }))
    ).toEqual({
      data: mondays.map((date, index) => row(date, index < 12 ? 77 : 76)),
      error: null
    });
  });

  it("clamps a month-end anchor and moves a Saturday back: 31 May, 30 June, 30 July 2027", () => {
    expect(
      planDeliverySchedule(
        base({
          firstDate: "2027-05-31",
          frequency: "Month",
          end: { count: 3 },
          totalQuantity: 300
        })
      )
    ).toEqual({
      data: [
        row("2027-05-31", 100),
        row("2027-06-30", 100),
        // 31 July 2027 is a Saturday.
        row("2027-07-30", 100, "2027-07-31")
      ],
      error: null
    });
  });

  it("every 2 weeks counts two weeks from the first delivery", () => {
    expect(
      planDeliverySchedule(
        base({ frequency: "2 Weeks", end: { count: 3 }, totalQuantity: 30 })
      )
    ).toEqual({
      data: [
        row("2027-01-04", 10),
        row("2027-01-18", 10),
        row("2027-02-01", 10)
      ],
      error: null
    });
  });

  it("quarterly deliveries keep the first delivery's day of the month, clamped to a shorter month", () => {
    // Every date a weekday: 31 August, then 30 November and 29 February
    // (2028 is a leap year), and back to 31 May.
    expect(
      planDeliverySchedule(
        base({
          firstDate: "2027-08-31",
          frequency: "Quarter",
          end: { count: 4 },
          totalQuantity: 40
        })
      )
    ).toEqual({
      data: [
        row("2027-08-31", 10),
        row("2027-11-30", 10),
        row("2028-02-29", 10),
        row("2028-05-31", 10)
      ],
      error: null
    });
    // From 30 November 2026: 28 February and 30 May 2027 are Sundays, so
    // they move back to the Friday; 30 August 2027 is a Monday.
    expect(
      planDeliverySchedule(
        base({
          firstDate: "2026-11-30",
          frequency: "Quarter",
          end: { count: 4 },
          totalQuantity: 40
        })
      )
    ).toEqual({
      data: [
        row("2026-11-30", 10),
        row("2027-02-26", 10, "2027-02-28"),
        row("2027-05-28", 10, "2027-05-30"),
        row("2027-08-30", 10)
      ],
      error: null
    });
  });

  it("moves a delivery on a company holiday to the working day before", () => {
    expect(
      planDeliverySchedule(base({ holidays: new Set(["2027-01-11"]) }))
    ).toEqual({
      data: [row("2027-01-04", 5), row("2027-01-08", 5, "2027-01-11")],
      error: null
    });
  });

  it("moves a first delivery typed on a Sunday to the Monday after", () => {
    // Moving back would put it before the date typed; later rows move back.
    expect(planDeliverySchedule(base({ firstDate: "2027-01-03" }))).toEqual({
      data: [
        row("2027-01-04", 5, "2027-01-03"),
        row("2027-01-08", 5, "2027-01-10")
      ],
      error: null
    });
  });

  it("moves a date forward when the day before reaches the previous delivery", () => {
    // Tuesday 5 to Monday 11 January are holidays: the working day before the
    // second delivery is the first delivery's own day.
    const holidays = new Set([
      "2027-01-05",
      "2027-01-06",
      "2027-01-07",
      "2027-01-08",
      "2027-01-11"
    ]);
    expect(planDeliverySchedule(base({ holidays }))).toEqual({
      data: [row("2027-01-04", 5), row("2027-01-12", 5, "2027-01-11")],
      error: null
    });
  });

  it("stops at the last date on or before the end date", () => {
    const three = {
      data: [
        row("2027-01-04", 10),
        row("2027-01-11", 10),
        row("2027-01-18", 10)
      ],
      error: null
    };
    expect(
      planDeliverySchedule(
        base({ end: { endDate: "2027-01-24" }, totalQuantity: 30 })
      )
    ).toEqual(three);
    expect(
      planDeliverySchedule(
        base({ end: { endDate: "2027-01-18" }, totalQuantity: 30 })
      )
    ).toEqual(three);
  });

  it("splits a decimal total in steps of the smallest unit", () => {
    expect(
      planDeliverySchedule(
        base({ end: { count: 4 }, totalQuantity: 10.5 })
      ).data?.map((delivery) => delivery.quantity)
    ).toEqual([2.625, 2.625, 2.625, 2.625]);
    // 1.00001 is 100,001 steps of 0.00001: 33,334 + 33,334 + 33,333.
    expect(
      planDeliverySchedule(
        base({ end: { count: 3 }, totalQuantity: 1.00001 })
      ).data?.map((delivery) => delivery.quantity)
    ).toEqual([0.33334, 0.33334, 0.33333]);
  });

  it("refuses fewer than 2 and more than 120 deliveries", () => {
    const refused = {
      data: null,
      error: { code: "countRange" }
    };
    expect(planDeliverySchedule(base({ end: { count: 1 } }))).toEqual(refused);
    expect(
      planDeliverySchedule(base({ end: { count: 121 }, totalQuantity: 1000 }))
    ).toEqual(refused);
    expect(
      planDeliverySchedule(base({ end: { endDate: "2027-01-10" } }))
    ).toEqual(refused);
    // 4 January 2027 to 31 December 2029 is 157 weeks.
    expect(
      planDeliverySchedule(
        base({ end: { endDate: "2029-12-31" }, totalQuantity: 1000 })
      )
    ).toEqual(refused);
    expect(
      planDeliverySchedule(base({ end: { count: 120 }, totalQuantity: 120 }))
        .data
    ).toHaveLength(120);
  });

  it("refuses a total smaller than one unit per delivery", () => {
    const refused = {
      data: null,
      error: { code: "tooSmall" }
    };
    expect(planDeliverySchedule(base({ totalQuantity: 1 }))).toEqual(refused);
    expect(planDeliverySchedule(base({ totalQuantity: 0.00001 }))).toEqual(
      refused
    );
  });

  it("refuses a count or total that is not a positive number", () => {
    const wholeNumber = {
      data: null,
      error: { code: "countNotWhole" }
    };
    const positiveTotal = {
      data: null,
      error: { code: "quantity" }
    };
    expect(planDeliverySchedule(base({ end: { count: Number.NaN } }))).toEqual(
      wholeNumber
    );
    expect(planDeliverySchedule(base({ end: { count: 2.5 } }))).toEqual(
      wholeNumber
    );
    for (const totalQuantity of [0, -5, Number.NaN]) {
      expect(planDeliverySchedule(base({ totalQuantity }))).toEqual(
        positiveTotal
      );
    }
    expect(planDeliverySchedule(base({ firstDate: "not a date" }))).toEqual({
      data: null,
      error: { code: "firstDate" }
    });
    expect(
      planDeliverySchedule(base({ end: { endDate: "2027-13-45" } }))
    ).toEqual({ data: null, error: { code: "endDate" } });
    expect(
      planDeliverySchedule(base({ end: { endDate: "2027-01-03" } }))
    ).toEqual({
      data: null,
      error: { code: "endBeforeFirst" }
    });
    expect(planDeliverySchedule(base({ frequency: "Day" as never }))).toEqual({
      data: null,
      error: { code: "frequency" }
    });
  });

  it("refuses a date with no working day within a year of it", () => {
    // Every day of 2027 and 2028 a holiday: the Sunday first delivery cannot move.
    const holidays = new Set(
      Array.from({ length: 731 }, (_, day) =>
        parseDate("2027-01-01").add({ days: day }).toString()
      )
    );
    expect(
      planDeliverySchedule(base({ firstDate: "2027-01-03", holidays }))
    ).toEqual({
      data: null,
      error: { code: "noWorkingDay", date: "2027-01-03" }
    });
  });
});

describe("isDeliveryAfterDueBy", () => {
  const delivery = (promisedDate: string | null) => ({
    deliveryScheduleId: "ds-1",
    promisedDate
  });

  it("a scheduled delivery promised after the due-by date waits", () => {
    expect(isDeliveryAfterDueBy(delivery("2027-01-05"), "2027-01-04")).toBe(
      true
    );
    // A timestamp is compared by its date.
    expect(
      isDeliveryAfterDueBy(delivery("2027-01-05T00:00:00+00:00"), "2027-01-04")
    ).toBe(true);
  });

  it("a scheduled delivery promised on or before the due-by date ships", () => {
    expect(isDeliveryAfterDueBy(delivery("2027-01-04"), "2027-01-04")).toBe(
      false
    );
    expect(
      isDeliveryAfterDueBy(delivery("2027-01-04T23:59:59+00:00"), "2027-01-04")
    ).toBe(false);
    expect(isDeliveryAfterDueBy(delivery("2026-12-01"), "2027-01-04")).toBe(
      false
    );
  });

  it("an undated delivery, an unscheduled line and an order with no due-by date ship", () => {
    expect(isDeliveryAfterDueBy(delivery(null), "2027-01-04")).toBe(false);
    expect(
      isDeliveryAfterDueBy(
        { deliveryScheduleId: null, promisedDate: "2099-12-31" },
        "2027-01-04"
      )
    ).toBe(false);
    expect(isDeliveryAfterDueBy(delivery("2099-12-31"), null)).toBe(false);
  });
});

describe("isOpenGoodsLine", () => {
  const line = (
    salesOrderLineType: string | null,
    saleQuantity: number | string | null,
    quantitySent: number | string | null = 0
  ) => ({ salesOrderLineType, saleQuantity, quantitySent });

  it("a goods line with quantity left to ship is open", () => {
    for (const type of ["Part", "Material", "Tool", "Fixture", "Consumable"]) {
      expect(isOpenGoodsLine(line(type, 10, 3))).toBe(true);
    }
  });

  it("a goods line shipped in full, or with no quantity, is not open", () => {
    expect(isOpenGoodsLine(line("Part", 10, 10))).toBe(false);
    expect(isOpenGoodsLine(line("Part", 10, 12))).toBe(false);
    expect(isOpenGoodsLine(line("Part", null, null))).toBe(false);
    expect(isOpenGoodsLine(line("Part", 0))).toBe(false);
  });

  it("a service, comment or fixed asset line is never open", () => {
    expect(isOpenGoodsLine(line("Service", 10))).toBe(false);
    expect(isOpenGoodsLine(line("Comment", null))).toBe(false);
    expect(isOpenGoodsLine(line("Fixed Asset", 1))).toBe(false);
    expect(isOpenGoodsLine(line(null, 10))).toBe(false);
  });

  it("reads quantities given as NUMERIC strings", () => {
    expect(isOpenGoodsLine(line("Part", "10.00000", "9.50000"))).toBe(true);
    expect(isOpenGoodsLine(line("Part", "10.00000", "10.00000"))).toBe(false);
  });
});

describe("groupLinesBySchedule", () => {
  const line = (
    id: string,
    sortOrder: number,
    deliveryScheduleId: string | null = null,
    promisedDate: string | null = null
  ) => ({ id, sortOrder, deliveryScheduleId, promisedDate });

  it("keeps unscheduled lines in their order and puts a schedule's deliveries together where its first line sits", () => {
    const a = line("a", 1);
    const late = line("late", 2, "ds-1", "2027-02-01");
    const b = line("b", 3);
    const early = line("early", 4, "ds-1", "2027-01-04");
    const other = line("other", 5, "ds-2", "2027-01-11");

    expect(groupLinesBySchedule([a, late, b, early, other])).toEqual([
      { type: "line", line: a },
      { type: "schedule", scheduleId: "ds-1", lines: [early, late] },
      { type: "line", line: b },
      { type: "schedule", scheduleId: "ds-2", lines: [other] }
    ]);
  });

  it("orders a schedule's deliveries by promised date, then line order, undated last", () => {
    const undated = line("undated", 1, "ds-1");
    const second = line("second", 3, "ds-1", "2027-01-04");
    const first = line("first", 2, "ds-1", "2027-01-04");

    expect(groupLinesBySchedule([undated, second, first])).toEqual([
      { type: "schedule", scheduleId: "ds-1", lines: [first, second, undated] }
    ]);
  });

  it("returns nothing for no lines", () => {
    expect(groupLinesBySchedule([])).toEqual([]);
  });
});

describe("splitLineAmounts", () => {
  const amounts = (
    overrides: Partial<Parameters<typeof splitLineAmounts>[0]> = {}
  ) => ({
    shippingCost: 0,
    addOnCost: 0,
    nonTaxableAddOnCost: 0,
    ...overrides
  });

  it("splits 100.00 of shipping over 3 equal deliveries as 33.33, 33.33 and 33.34", () => {
    expect(
      splitLineAmounts(amounts({ shippingCost: 100 }), [10, 10, 10], 2)
    ).toEqual([
      amounts({ shippingCost: 33.33 }),
      amounts({ shippingCost: 33.33 }),
      amounts({ shippingCost: 33.34 })
    ]);
  });

  it("splits amounts in proportion to quantity", () => {
    // 90 × 1/3 = 30; 10 × 1/3 = 3.333 → 3.33, the rest 6.67; 7 × 1/3 = 2.333.
    expect(
      splitLineAmounts(
        amounts({ shippingCost: 90, addOnCost: 10, nonTaxableAddOnCost: 7 }),
        [1, 2],
        2
      )
    ).toEqual([
      amounts({ shippingCost: 30, addOnCost: 3.33, nonTaxableAddOnCost: 2.33 }),
      amounts({ shippingCost: 60, addOnCost: 6.67, nonTaxableAddOnCost: 4.67 })
    ]);
  });

  it("returns no parts for no deliveries, and the whole amount on the last when no delivery has a quantity", () => {
    expect(splitLineAmounts(amounts({ shippingCost: 100 }), [], 2)).toEqual([]);
    expect(splitLineAmounts(amounts({ shippingCost: 100 }), [0, 0], 2)).toEqual(
      [amounts(), amounts({ shippingCost: 100 })]
    );
  });
});
