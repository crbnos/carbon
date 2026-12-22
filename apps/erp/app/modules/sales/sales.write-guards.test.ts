// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { EntitlementError } from "@carbon/errors";
import { testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import {
  createContractLine,
  updateContractLine
} from "~/modules/sales/sales.server";
import {
  CONTRACT_LINE_CHANGED,
  contractLineWriteResult,
  salesRulesEntitlementRefusal,
  updatedDocuments
} from "~/modules/sales/sales.service";

const ctx = testContext();

describe("a document field write", () => {
  it("reports another company's customer, which the composite key refuses, as not found", () => {
    const refused = { data: null, error: { code: "23503", message: "fk" } };
    expect(
      updatedDocuments(ctx, refused as never, {
        field: "customerId",
        documents: "quotes"
      })
    ).toMatchObject({ category: "notFound" });
    // Another field's key is not the customer's.
    expect(
      updatedDocuments(ctx, refused as never, {
        field: "currencyCode",
        documents: "quotes"
      })
    ).toMatchObject({ category: "internal" });
  });
});

describe("a contract line write's refusal", () => {
  const refused = (code: string, message: string) => ({
    data: null,
    error: { code, message }
  });

  it("is a conflict when another save changed the line", () => {
    expect(
      contractLineWriteResult(ctx, refused(CONTRACT_LINE_CHANGED, "Changed"))
    ).toMatchObject({ category: "conflict", message: "Changed" });
  });

  it.each([
    ["CONTRACT_LINE_TAX", "Tax code TC has no rate in force on 2026-10-01"],
    [
      "CONTRACT_LINE_NOT_SERVICE",
      "A service contract line must be a Service item"
    ],
    [
      "CONTRACT_LINE_NUMBER_TAKEN",
      "Another line of this contract has the number 0001"
    ]
  ])("is a rule with its own message for %s", (code, message) => {
    expect(contractLineWriteResult(ctx, refused(code, message))).toMatchObject({
      category: "rule",
      message
    });
  });

  it("is unavailable for a lost connection, which a retry gets past", () => {
    expect(
      contractLineWriteResult(ctx, refused("08006", "connection failure"))
    ).toMatchObject({ category: "unavailable" });
  });

  it("is internal for a fault in our SQL", () => {
    expect(
      contractLineWriteResult(ctx, refused("22012", "division by zero"))
    ).toMatchObject({ category: "internal" });
  });

  it("answers the line it wrote", () => {
    expect(
      contractLineWriteResult(ctx, { data: { id: "line-1" }, error: null })
    ).toEqual({ id: "line-1" });
  });
});

describe("a sales rule write", () => {
  it("turns only the entitlement throw into a refusal", () => {
    expect(
      salesRulesEntitlementRefusal(
        ctx,
        new EntitlementError({
          message: "SALES_RULES requires an upgraded plan"
        })
      )
    ).toMatchObject({ category: "entitlement" });
    const failure = new Error("connection reset");
    expect(() => salesRulesEntitlementRefusal(ctx, failure)).toThrow(failure);
  });
});

describe("a contract line's billing method", () => {
  const line = {
    customerContractId: "contract-1",
    revenueType: "One-time",
    itemId: "item-1",
    quantity: 1,
    rate: 100,
    discountPercent: 0,
    taxPercent: 0,
    startDate: "2026-11-01",
    revenueMethod: "Daily"
  } as const;

  it("is Fixed on a new line that names none, as the line form defaults it", () => {
    const parsed = createContractLine.input.parse(line);
    expect(parsed.billingMethod).toBe("Fixed");
  });

  it("is left out of an update that names none, so the stored one is kept", () => {
    const parsed = updateContractLine.input.parse({
      id: "line-1",
      customerContractId: "contract-1",
      description: "Support"
    });
    expect(parsed).toEqual({
      id: "line-1",
      customerContractId: "contract-1",
      description: "Support"
    });
  });
});
