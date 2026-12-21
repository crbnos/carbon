// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}
// Destination rules gate on where the goods go. The bill-to is a different
// address and often a different country, so it never stands in for the
// ship-to, and a drop shipment never falls back to the order header: with no
// ship-to the location is null, and the rule fails closed. The end-to-end
// case is in tests/integration/invoicing/automate-invoice.test.ts.

import { describe, expect, it } from "vitest";
import { salesInvoiceShipTo, salesOrderShipTo } from "./server";

describe("salesInvoiceShipTo", () => {
  it("uses the invoice's ship-to, never its bill-to", () => {
    const invoice = {
      customerId: "cust_1",
      invoiceCustomerLocationId: "loc_us"
    };
    expect(
      salesInvoiceShipTo(invoice, { customerLocationId: "loc_ir" })
    ).toEqual({ customerId: "cust_1", customerLocationId: "loc_ir" });
  });

  it.each([
    ["no ship-to", { customerLocationId: null }],
    ["no shipment row", null]
  ])("leaves the location empty with %s", (_, shipment) => {
    const invoice = {
      customerId: "cust_1",
      invoiceCustomerLocationId: "loc_us"
    };
    expect(salesInvoiceShipTo(invoice, shipment)).toEqual({
      customerId: "cust_1",
      customerLocationId: null
    });
  });
});

describe("salesOrderShipTo", () => {
  const order = { customerId: "cust_1", customerLocationId: "loc_us" };

  it("uses the order header when the order does not drop-ship", () => {
    expect(
      salesOrderShipTo(order, {
        dropShipment: false,
        customerId: "cust_2",
        customerLocationId: "loc_ir"
      })
    ).toEqual({ customerId: "cust_1", customerLocationId: "loc_us" });
  });

  it("uses the drop shipment's customer and location, never the header's", () => {
    expect(
      salesOrderShipTo(order, {
        dropShipment: true,
        customerId: "cust_2",
        customerLocationId: "loc_ir"
      })
    ).toEqual({ customerId: "cust_2", customerLocationId: "loc_ir" });
  });

  it("leaves a drop shipment with no location empty, keeping the order's customer", () => {
    expect(
      salesOrderShipTo(order, {
        dropShipment: true,
        customerId: null,
        customerLocationId: null
      })
    ).toEqual({ customerId: "cust_1", customerLocationId: null });
  });

  it("leaves both empty when the order is missing", () => {
    expect(salesOrderShipTo(null, null)).toEqual({
      customerId: null,
      customerLocationId: null
    });
  });
});
