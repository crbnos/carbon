// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import SalesInvoiceEmail from "../SalesInvoiceEmail";

const company = {
  name: "Acme Manufacturing",
  logoLightIcon: null,
  baseCurrencyCode: "USD"
} as unknown as Database["public"]["Views"]["companies"]["Row"];

export default function SalesInvoiceEmailPreview() {
  return (
    <SalesInvoiceEmail
      company={company}
      locale="en-US"
      summary={{
        invoiceNumber: "INV-000123",
        dateIssued: "Dec 10, 2026",
        dateDue: "Jan 9, 2027",
        paymentTerms: "Net 30",
        currency: "USD",
        subtotal: "1,300.00",
        discount: "",
        addOns: "",
        shipping: "",
        tax: "260.00",
        total: "1,560.00"
      }}
      recipient={{
        firstName: "John",
        lastName: "Smith",
        email: "john.smith@example.com"
      }}
      sender={{
        firstName: "Acme Manufacturing",
        lastName: "",
        email: "billing@example.com"
      }}
    />
  );
}
