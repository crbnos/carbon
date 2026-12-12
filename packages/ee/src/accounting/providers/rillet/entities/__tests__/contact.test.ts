// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type { Accounting } from "../../../../core/types";
import { AccountingApiError } from "../../../../core/utils";
import { mapContactToRilletCustomer } from "../customer";
import {
  mapPaymentTermsToRilletDays,
  writeDroppingUnregisteredReferences
} from "../shared";
import { mapContactToRilletVendor } from "../vendor";

const makeContact = (
  overrides?: Partial<Accounting.Contact>
): Accounting.Contact => ({
  id: "cust-1",
  name: "Acme Manufacturing",
  firstName: "Jane",
  lastName: "Doe",
  companyId: "company-1",
  email: "jane@acme.example",
  website: null,
  taxId: null,
  currencyCode: "USD",
  balance: null,
  creditLimit: null,
  paymentTerms: null,
  updatedAt: "2026-07-01T12:00:00.000Z",
  workPhone: "555-0100",
  mobilePhone: "555-0101",
  fax: null,
  homePhone: null,
  isVendor: false,
  isCustomer: true,
  addresses: [
    {
      label: "HQ",
      type: null,
      line1: "1 Factory Way",
      line2: "Suite 2",
      city: "Cleveland",
      country: "US",
      region: "OH",
      postalCode: "44101"
    }
  ],
  raw: {},
  ...overrides
});

describe("mapContactToRilletCustomer", () => {
  it("maps name, MAIN_SENDER email, the complete address, payment terms and the carbon reference", () => {
    const payload = mapContactToRilletCustomer(
      makeContact({ paymentTerms: "30" })
    );

    expect(payload).toEqual({
      name: "Acme Manufacturing",
      emails: [{ email: "jane@acme.example", type: "MAIN_SENDER" }],
      address: {
        line1: "1 Factory Way",
        line2: "Suite 2",
        city: "Cleveland",
        state: "OH",
        zip_code: "44101",
        country: "US"
      },
      payment_terms: 30,
      external_references: [
        { type: "carbon", id: "cust-1" },
        { type: "carbon-company", id: "company-1" }
      ]
    });
  });

  it("produces the minimal payload when email/address/terms are absent", () => {
    const payload = mapContactToRilletCustomer(
      makeContact({ email: undefined, addresses: [], paymentTerms: null })
    );

    expect(payload).toEqual({
      name: "Acme Manufacturing",
      external_references: [
        { type: "carbon", id: "cust-1" },
        { type: "carbon-company", id: "company-1" }
      ]
    });
  });
});

describe("mapContactToRilletVendor", () => {
  it("maps the flat vendor email, tax_id, capped payment terms and the carbon reference", () => {
    const payload = mapContactToRilletVendor(
      makeContact({
        id: "supp-1",
        taxId: "12-3456789",
        paymentTerms: "45",
        isVendor: true,
        isCustomer: false
      })
    );

    expect(payload).toEqual({
      name: "Acme Manufacturing",
      email: "jane@acme.example",
      address: {
        line1: "1 Factory Way",
        line2: "Suite 2",
        city: "Cleveland",
        state: "OH",
        zip_code: "44101",
        country: "US"
      },
      payment_terms: 45,
      tax_id: "12-3456789",
      external_references: [
        { type: "carbon", id: "supp-1" },
        { type: "carbon-company", id: "company-1" }
      ]
    });
  });

  it("produces the minimal payload when optional fields are absent", () => {
    const payload = mapContactToRilletVendor(
      makeContact({
        email: undefined,
        addresses: [],
        paymentTerms: null,
        taxId: null
      })
    );

    expect(payload).toEqual({
      name: "Acme Manufacturing",
      external_references: [
        { type: "carbon", id: "cust-1" },
        { type: "carbon-company", id: "company-1" }
      ]
    });
  });
});

describe("mapPaymentTermsToRilletDays", () => {
  it("parses only bare non-negative integers, honoring the optional cap", () => {
    expect(mapPaymentTermsToRilletDays(null)).toBeUndefined();
    expect(mapPaymentTermsToRilletDays("")).toBeUndefined();
    expect(mapPaymentTermsToRilletDays("Net 30")).toBeUndefined();
    expect(mapPaymentTermsToRilletDays("-5")).toBeUndefined();
    expect(mapPaymentTermsToRilletDays("30.5")).toBeUndefined();
    expect(mapPaymentTermsToRilletDays(" 30 ")).toBe(30);
    expect(mapPaymentTermsToRilletDays("0")).toBe(0);
    expect(mapPaymentTermsToRilletDays("240", { max: 180 })).toBeUndefined();
    expect(mapPaymentTermsToRilletDays("180", { max: 180 })).toBe(180);
  });
});

describe("writeDroppingUnregisteredReferences", () => {
  const referenceError = new AccountingApiError("rillet", "create vendor", {
    statusCode: 400,
    statusText: "Bad Request",
    providerMessage:
      "External reference type does not exist: carbon. The existing external reference types are: . Please ensure that you are using an existing type or add a new type in the Rillet settings."
  });

  it("retries without external_references when the org has no registered types", async () => {
    const calls: unknown[] = [];
    const result = await writeDroppingUnregisteredReferences(
      { name: "MyVendor", external_references: [{ type: "carbon", id: "x" }] },
      async (payload) => {
        calls.push(payload);
        if ("external_references" in payload) throw referenceError;
        return { id: "vendor-1" };
      }
    );

    expect(result).toEqual({ id: "vendor-1" });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({ name: "MyVendor" });
  });
});
