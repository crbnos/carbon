// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import SalesInvoiceEmail from "../SalesInvoiceEmail";

export default function SalesInvoiceEmailPreview() {
  return (
    <SalesInvoiceEmail
      companyName="Acme Manufacturing"
      recipientName="John"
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
    />
  );
}
