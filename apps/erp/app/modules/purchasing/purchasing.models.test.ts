// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { ReceiptReceivedStock } from "./purchasing.models";
import {
  canCreatePurchaseOrderRevision,
  purchasingRfqFinalizeValidator,
  supplierQuoteFinalizeValidator,
  defaultPurchaseOrderSupplierParties,
  isPurchaseOrderBulkDeletable,
  isPurchaseOrderForceDeleteConfirmed,
  linesMissingPromisedDate,
  missingPromisedDateRefusal,
  leaseDetailsValidator,
  leaseDurationOf,
  leaseEndDate,
  leaseLineValidator,
  leaseModifyValidator,
  outsideProcessingTargetRefusal,
  purchaseOrderLineMoveRefusal,
  purchaseOrderMoveSourceRefusal,
  leasePaymentValidator,
  leasePurchaseValidator,
  leaseTermColumns,
  leaseTerminateValidator,
  leaseValidator,
  lockedReturnLineField,
  orderItemSupplierFiles,
  PURCHASE_ORDER_LOCKED_STATUSES,
  planReceiptReversal,
  purchaseOrderDeleteRefusal,
  purchaseOrderForceDeleteApprovalRefusal,
  purchaseOrderForceDeleteBlockerMessage,
  purchaseOrderForceDeleteNotificationId,
  purchaseOrderForceDeleteRequestValidator,
  purchaseOrderForceDeleteUsedStockMessage,
  purchaseOrderForceDeleteWithdrawRefusal,
  purchaseOrderLineDateRefusal,
  purchaseOrderPartNumberRefusal,
  purchaseOrderStatusAfterReversal,
  purchaseOrderStatusType,
  purchaseOrderValidator,
  receivedAfterReceiptReversal,
  resolveLeaseDates,
  shortClosePurchaseOrderLineRefusal,
  splitRfqFileAttachments,
  supplierContactEmailRequiredValidator,
  supplierContactValidator,
  supplierQuoteValidator,
  withDefaultSupplierPrintFields
} from "./purchasing.models";

const ORDER_DATE = "2026-06-01";

describe("canCreatePurchaseOrderRevision", () => {
  // Full eligibility matrix for reopening (newStatus = "Draft").

  it("is never eligible for a target status that is not a reopen", () => {
    for (const newStatus of purchaseOrderStatusType) {
      if (newStatus === "Draft" || newStatus === "Planned") continue;
      for (const currentStatus of purchaseOrderStatusType) {
        expect(
          canCreatePurchaseOrderRevision({
            newStatus,
            currentStatus,
            orderDate: ORDER_DATE
          })
        ).toBe(false);
      }
    }
  });
});

// The contact requirement lives on the supplier record, checked at release,
// so a draft with no supplier location must still save.
describe("document validators", () => {
  it("save a draft whose optional supplier location is null", () => {
    expect(
      purchaseOrderValidator.safeParse({
        id: "po_1",
        purchaseOrderType: "Purchase",
        supplierId: "sup_1",
        supplierReference: "PO-4417"
      }).success
    ).toBe(true);
    expect(
      supplierQuoteValidator.safeParse({
        id: "sq_1",
        supplierQuoteType: "Purchase",
        supplierId: "sup_1",
        supplierReference: "RFQ-9"
      }).success
    ).toBe(true);
  });
});

const leaseTerms = {
  supplierId: "supplier-1",
  commencementDate: "2027-01-01",
  endDate: "2029-12-31",
  paymentFrequency: "Monthly",
  paymentTiming: "Arrears",
  discountRate: "6",
  currencyCode: "USD"
};
const parseLease = (overrides: Record<string, string>) =>
  leaseValidator.safeParse({ ...leaseTerms, ...overrides });

describe("leaseValidator", () => {
  it("accepts a lease with only the required terms", () => {
    const result = parseLease({});
    expect(result.success).toBe(true);
    expect(result.data?.annualEscalationPercent).toBe(0);
  });

  it("refuses a notice date after the end date", () => {
    expect(parseLease({ noticeDate: "2030-01-31" }).success).toBe(false);
    expect(parseLease({ noticeDate: "2029-09-30" }).success).toBe(true);
  });
});

describe("lease durations", () => {
  it("ends a preset the day before the same date N months on", () => {
    expect(leaseEndDate("2027-01-01", "36")).toBe("2029-12-31");
    expect(leaseEndDate("2027-01-31", "12")).toBe("2028-01-30");
    expect(leaseEndDate("2027-01-01", "open")).toBeNull();
    expect(leaseEndDate("2027-01-01", "custom", "2027-06-30")).toBe(
      "2027-06-30"
    );
  });

  it("reads the duration back from the dates", () => {
    const of = (endDate: string | null) =>
      leaseDurationOf({ commencementDate: "2027-01-01", endDate });
    expect(of("2029-12-31")).toBe("36");
    expect(of(null)).toBe("open");
    expect(of("2029-06-30")).toBe("custom");
  });

  it("needs an end date only for a custom duration", () => {
    const parse = (overrides: Record<string, string>) =>
      leaseValidator.safeParse({
        ...leaseTerms,
        endDate: undefined,
        ...overrides
      });
    expect(parse({ duration: "open" }).success).toBe(true);
    expect(parse({ duration: "36" }).success).toBe(true);
    expect(parse({ duration: "custom" }).success).toBe(false);
    expect(parse({ duration: "custom", endDate: "2026-12-31" }).success).toBe(
      false
    );
    expect(parse({ duration: "custom", endDate: "2027-06-30" }).success).toBe(
      true
    );
  });
});

describe("leaseLineValidator", () => {
  const parse = (overrides: Record<string, string>) =>
    leaseLineValidator.safeParse({
      leaseId: "lease-1",
      description: "Forklift FL-12",
      paymentAmount: "10000",
      ...overrides
    });

  it("needs an amount for a reasonably certain purchase option", () => {
    expect(parse({ purchaseOptionReasonablyCertain: "on" }).success).toBe(
      false
    );
    expect(
      parse({
        purchaseOptionReasonablyCertain: "on",
        purchaseOptionAmount: "20000"
      }).success
    ).toBe(true);
  });
});

describe("leasePaymentValidator", () => {
  it("refuses a period that ends before it starts", () => {
    expect(
      leasePaymentValidator.safeParse({
        leaseId: "lease-1",
        leaseLineId: "line-1",
        periodStart: "2027-02-01",
        periodEnd: "2027-01-31",
        dueDate: "2027-01-31",
        amount: "100"
      }).success
    ).toBe(false);
  });
});

describe("leaseModifyValidator", () => {
  const terms = {
    effectiveDate: "2028-01-01",
    endDate: "2029-12-31",
    discountRate: "7",
    lines: [{ leaseLineId: "line-1", paymentAmount: "10000" }],
    paymentFrequency: "Monthly"
  };

  it("refuses an end date before the effective date", () => {
    expect(
      leaseModifyValidator.safeParse({ ...terms, endDate: "2027-12-31" })
        .success
    ).toBe(false);
  });
});

describe("lease dates", () => {
  it.each(
    ["commencementDate", "endDate", "noticeDate", "invoiceFromDate"].flatMap(
      (field) =>
        ["2027-02-30", "01/02/2027", "soon"].map((value) => [field, value])
    )
  )("refuses %s = %s", (field, value) => {
    expect(parseLease({ [field]: value }).success).toBe(false);
  });

  it("reports a bad commencement date instead of throwing from the notice refine", () => {
    expect(() =>
      parseLease({
        commencementDate: "not-a-date",
        duration: "36",
        noticeDate: "2029-06-30"
      })
    ).not.toThrow();
  });

  it("refuses a payment row date, and a Modify date, that is not a date", () => {
    expect(
      leasePaymentValidator.safeParse({
        leaseId: "lease-1",
        leaseLineId: "line-1",
        periodStart: "2027-01-01",
        periodEnd: "2027-01-31",
        dueDate: "2027-01-32",
        amount: "100"
      }).success
    ).toBe(false);
    expect(
      leaseModifyValidator.safeParse({
        effectiveDate: "2028-1-1",
        endDate: "2029-12-31",
        discountRate: "7",
        lines: [],
        paymentFrequency: "Monthly"
      }).success
    ).toBe(false);
  });
});

describe("resolveLeaseDates", () => {
  const current = {
    commencementDate: "2027-01-01",
    invoiceFromDate: "2027-01-01"
  };

  it("moves invoicing with the commencement while it still starts there", () => {
    expect(
      resolveLeaseDates(current, {
        commencementDate: "2027-03-01",
        invoiceFromDate: "2027-01-01"
      }).invoiceFromDate
    ).toBe("2027-03-01");
    expect(
      resolveLeaseDates(current, { commencementDate: "2027-03-01" })
        .invoiceFromDate
    ).toBe("2027-03-01");
  });

  it("keeps an invoice-from date that was moved, or that the same save moves", () => {
    expect(
      resolveLeaseDates(
        { commencementDate: "2027-01-01", invoiceFromDate: "2027-06-01" },
        { commencementDate: "2027-03-01", invoiceFromDate: "2027-06-01" }
      ).invoiceFromDate
    ).toBe("2027-06-01");
    expect(
      resolveLeaseDates(current, {
        commencementDate: "2027-03-01",
        invoiceFromDate: "2027-05-01"
      }).invoiceFromDate
    ).toBe("2027-05-01");
  });
});

describe("leaseTermColumns", () => {
  it("writes the terms only, never what activation owns", () => {
    const parsed = leaseValidator.parse({
      supplierId: "supplier-1",
      commencementDate: "2027-01-01",
      duration: "12",
      paymentFrequency: "Monthly",
      paymentTiming: "Arrears",
      discountRate: "6",
      currencyCode: "USD",
      noticeDate: ""
    });
    const columns = leaseTermColumns({
      ...parsed,
      // An MCP caller's extra keys reach the service unfiltered.
      ...({ status: "Active", commencementJournalId: "j-1" } as object)
    });
    expect(columns).not.toHaveProperty("status");
    expect(columns).not.toHaveProperty("commencementJournalId");
    expect(columns).toMatchObject({
      endDate: "2027-12-31",
      invoiceFromDate: "2027-01-01",
      noticeDate: null
    });
  });
});

describe("leaseDetailsValidator", () => {
  it("refuses a notice date after the end date it is checked against", () => {
    expect(
      leaseDetailsValidator.safeParse({
        noticeDate: "2030-01-31",
        endDate: "2029-12-31"
      }).success
    ).toBe(false);
    expect(
      leaseDetailsValidator.safeParse({
        noticeDate: "2029-09-30",
        endDate: "2029-12-31"
      }).success
    ).toBe(true);
    expect(leaseDetailsValidator.safeParse({ name: "Forklift" }).success).toBe(
      true
    );
  });
});

describe("lease action validators", () => {
  it("terminate defaults the penalty to 0", () => {
    expect(
      leaseTerminateValidator.safeParse({ terminationDate: "2028-06-30" }).data
        ?.penaltyAmount
    ).toBe(0);
  });

  it.each([
    [
      "a negative termination penalty",
      leaseTerminateValidator.safeParse({
        terminationDate: "2028-06-30",
        penaltyAmount: "-1"
      })
    ],
    [
      "a negative purchase price",
      leasePurchaseValidator.safeParse({
        exerciseDate: "2029-12-31",
        purchasePrice: "-5",
        fixedAssetClassId: "class-1",
        name: "Forklift FL-12"
      })
    ]
  ])("refuses %s", (_, result) => {
    expect(result.success).toBe(false);
  });
});

describe("isPurchaseOrderBulkDeletable", () => {
  it("accepts Draft and Planned only", () => {
    expect(isPurchaseOrderBulkDeletable("Draft")).toBe(true);
    expect(isPurchaseOrderBulkDeletable("Planned")).toBe(true);
    for (const status of purchaseOrderStatusType) {
      if (status === "Draft" || status === "Planned") continue;
      expect(isPurchaseOrderBulkDeletable(status)).toBe(false);
    }
    expect(isPurchaseOrderBulkDeletable(null)).toBe(false);
  });
});

describe("shortClosePurchaseOrderLineRefusal", () => {
  const receivable = {
    purchaseOrderLineType: "Part",
    quantityToReceive: 6,
    receivedComplete: false
  };

  it("refuses every unreleased status, so stopping receiving never releases an order", () => {
    // A Draft with every line closed recomputes to Completed: the bypass TCK-31 reported.
    for (const status of [
      "Draft",
      "Planned",
      "Needs Approval",
      "To Review",
      "Rejected",
      "Closed",
      null
    ]) {
      expect(
        shortClosePurchaseOrderLineRefusal("close", { ...receivable, status })
      ).toBe(
        "Receiving can only be closed or reopened on a released purchase order"
      );
      expect(
        shortClosePurchaseOrderLineRefusal("reopen", {
          ...receivable,
          status,
          receivedComplete: true
        })
      ).toBe(
        "Receiving can only be closed or reopened on a released purchase order"
      );
    }
  });

  it("allows a receivable line on every released status", () => {
    for (const status of [
      "To Receive",
      "To Receive and Invoice",
      "To Invoice",
      "Completed"
    ]) {
      expect(
        shortClosePurchaseOrderLineRefusal("close", { ...receivable, status })
      ).toBeNull();
      expect(
        shortClosePurchaseOrderLineRefusal("reopen", {
          ...receivable,
          status,
          receivedComplete: true
        })
      ).toBeNull();
    }
  });

  it("refuses a line that is never received", () => {
    for (const purchaseOrderLineType of ["Comment", "G/L Account"]) {
      expect(
        shortClosePurchaseOrderLineRefusal("close", {
          ...receivable,
          status: "To Receive",
          purchaseOrderLineType
        })
      ).toBe("This line cannot be received");
    }
  });

  it("refuses a line with nothing left to receive", () => {
    for (const quantityToReceive of [0, -1, null]) {
      expect(
        shortClosePurchaseOrderLineRefusal("close", {
          ...receivable,
          status: "To Receive",
          quantityToReceive
        })
      ).toBe("This line has no outstanding quantity to receive");
    }
  });

  it("refuses the intent the line is already in", () => {
    expect(
      shortClosePurchaseOrderLineRefusal("close", {
        ...receivable,
        status: "To Receive",
        receivedComplete: true
      })
    ).toBe("Receiving is already closed for this line");
    expect(
      shortClosePurchaseOrderLineRefusal("reopen", {
        ...receivable,
        status: "To Receive"
      })
    ).toBe("Receiving is not closed for this line");
  });
});

describe("purchaseOrderDeleteRefusal", () => {
  it("allows a Draft or Planned order whoever asks", () => {
    for (const status of ["Draft", "Planned"]) {
      expect(
        purchaseOrderDeleteRefusal({ status, requestedBy: "u2", userId: "u1" })
      ).toBeNull();
    }
  });

  it("refuses every released or closed order", () => {
    for (const status of PURCHASE_ORDER_LOCKED_STATUSES) {
      expect(
        purchaseOrderDeleteRefusal({ status, requestedBy: null, userId: "u1" })
      ).toBe("status");
    }
  });

  it("lets only the requester delete an order that needs approval", () => {
    const needsApproval = { status: "Needs Approval", userId: "u1" };
    expect(
      purchaseOrderDeleteRefusal({ ...needsApproval, requestedBy: "u1" })
    ).toBeNull();
    expect(
      purchaseOrderDeleteRefusal({ ...needsApproval, requestedBy: "u2" })
    ).toBe("notRequester");
    // No pending request left: nothing to protect.
    expect(
      purchaseOrderDeleteRefusal({ ...needsApproval, requestedBy: null })
    ).toBeNull();
  });
});

describe("lockedReturnLineField", () => {
  const saved = {
    quantity: 4,
    itemId: "item-1",
    unitPrice: 10,
    restockFeePercent: 0.1,
    unitOfMeasureCode: "EA",
    purchaseOrderLineId: "pol-1",
    receiptLineId: null,
    purchaseInvoiceLineId: null
  };
  const unchanged = {
    quantity: 4,
    itemId: "item-1",
    unitPrice: 10,
    restockFeePercent: 0.1,
    unitOfMeasureCode: "EA",
    purchaseOrderLineId: "pol-1"
  };

  it("names the first locked field that moves", () => {
    expect(lockedReturnLineField({ ...unchanged, quantity: 5 }, saved)).toBe(
      "Quantity"
    );
    expect(
      lockedReturnLineField({ ...unchanged, receiptLineId: "rl-1" }, saved)
    ).toBe("Receipt line link");
  });

  it("ignores a field that was not sent", () => {
    expect(
      lockedReturnLineField(
        {
          ...unchanged,
          restockFeePercent: undefined,
          unitOfMeasureCode: undefined
        },
        saved
      )
    ).toBeNull();
  });
});

describe("orderItemSupplierFiles", () => {
  const file = (itemId: string, path: string) => ({ itemId, path });

  it("orders by first appearance of each item, keeping each item's order", () => {
    const files = [
      file("b", "b/model.step"),
      file("a", "a/model.step"),
      file("b", "b/drawing.pdf"),
      file("a", "a/drawing.pdf")
    ];
    expect(
      orderItemSupplierFiles(["a", "b", "a"], files).map((f) => f.path)
    ).toEqual([
      "a/model.step",
      "a/drawing.pdf",
      "b/model.step",
      "b/drawing.pdf"
    ]);
  });

  it("keeps only the ticked paths of the items asked for", () => {
    const files = [
      file("a", "a/model.step"),
      file("a", "a/drawing.pdf"),
      file("c", "c/drawing.pdf")
    ];
    expect(
      orderItemSupplierFiles(["a"], files, [
        "a/drawing.pdf",
        // Another item's file, or any other path, is never shared.
        "c/drawing.pdf",
        "other-company/secret.pdf"
      ]).map((f) => f.path)
    ).toEqual(["a/drawing.pdf"]);
  });
});

describe("splitRfqFileAttachments", () => {
  const model = (id: string, size: number) => ({ id, size });

  it("attaches what fits in line order and links the rest", () => {
    const { attach, link } = splitRfqFileAttachments(
      [model("a", 10), model("big", 30), model("b", 5)],
      20
    );
    expect(attach.map((m) => m.id)).toEqual(["a", "b"]);
    expect(link.map((m) => m.id)).toEqual(["big"]);
  });
});

describe("purchaseOrderLineDateRefusal", () => {
  const editable = (
    field: Parameters<typeof purchaseOrderLineDateRefusal>[0],
    receivedComplete = false
  ) =>
    purchaseOrderStatusType.filter(
      (status) =>
        purchaseOrderLineDateRefusal(field, { status, receivedComplete }) ===
        null
    );

  it("fixes the required date while in approval and once complete", () => {
    expect(editable("requiredDate")).toEqual([
      "Draft",
      "Planned",
      "To Review",
      "To Receive",
      "To Receive and Invoice",
      "To Invoice",
      "Rejected"
    ]);
  });

  it("keeps an open line's promised date editable until the order is fully received", () => {
    expect(editable("promisedDate")).toEqual([
      "Draft",
      "Planned",
      "Needs Approval",
      "To Review",
      "To Receive",
      "To Receive and Invoice",
      "Rejected"
    ]);
  });

  it("fixes the promised date of a line received complete", () => {
    expect(editable("promisedDate", true)).toEqual([]);
  });

  it("always lets the delivery date be corrected", () => {
    expect(editable("receivedDate", true)).toEqual([
      ...purchaseOrderStatusType
    ]);
  });
});

describe("supplierContactValidator", () => {
  it("accepts a contact with a name and no email", () => {
    const result = supplierContactValidator.safeParse({ firstName: "Test" });
    expect(result.success).toBe(true);
  });
  it("turns an empty email into undefined", () => {
    const result = supplierContactValidator.safeParse({
      firstName: "Test",
      email: ""
    });
    expect(result.success && result.data.email).toBe(undefined);
  });
  it("refuses a contact with no name and no email", () => {
    const result = supplierContactValidator.safeParse({});
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["firstName"]);
  });
  it("refuses an invalid email", () => {
    const result = supplierContactValidator.safeParse({
      firstName: "Test",
      email: "not-an-email"
    });
    expect(result.success).toBe(false);
  });
});

describe("supplierContactEmailRequiredValidator", () => {
  it("refuses a contact with a name and no email", () => {
    const result = supplierContactEmailRequiredValidator.safeParse({
      firstName: "Test"
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["email"]);
  });
  it("accepts a contact with an email", () => {
    const result = supplierContactEmailRequiredValidator.safeParse({
      firstName: "Test",
      email: "test@example.com"
    });
    expect(result.success).toBe(true);
  });
});

describe("linesMissingPromisedDate", () => {
  const line = (
    promisedDate: string | null,
    itemReadableId: string | null,
    type = "Part",
    description: string | null = null
  ) => ({
    purchaseOrderLineType: type,
    promisedDate,
    itemReadableId,
    description
  });

  it("names the lines with no date by item, else description, else place", () => {
    expect(
      linesMissingPromisedDate(
        [
          line("2026-12-01", "P-1"),
          line(null, "P-2"),
          line(null, null, "Service", "Calibration"),
          line(null, null)
        ],
        null
      )
    ).toEqual(["P-2", "Calibration", "line 4"]);
  });

  it("skips Comment lines, and the order's date covers every line", () => {
    expect(
      linesMissingPromisedDate([line(null, null, "Comment")], null)
    ).toEqual([]);
    expect(linesMissingPromisedDate([line(null, "P-1")], "2026-12-01")).toEqual(
      []
    );
  });
});

describe("missingPromisedDateRefusal", () => {
  it("names up to three lines", () => {
    expect(missingPromisedDateRefusal([])).toBeNull();
    expect(missingPromisedDateRefusal(["P-1"])).toBe(
      "Add a promised date to P-1 before you finalize this purchase order."
    );
    expect(missingPromisedDateRefusal(["P-1", "P-2"])).toBe(
      "Add a promised date to P-1 and P-2 before you finalize this purchase order."
    );
    expect(
      missingPromisedDateRefusal(["P-1", "P-2", "P-3", "P-4", "P-5"])
    ).toBe(
      "Add a promised date to P-1, P-2, P-3 and 2 more before you finalize this purchase order."
    );
  });

  it("names the action it blocks", () => {
    expect(missingPromisedDateRefusal(["P-1"], "approve")).toBe(
      "Add a promised date to P-1 before you approve this purchase order."
    );
  });
});

describe("purchase order force delete", () => {
  const noBlockers = {
    shipments: [],
    invoices: [],
    payments: []
  };

  it("names the order and the request in its notifications", () => {
    expect(purchaseOrderForceDeleteNotificationId("po_1", "pofd_2")).toBe(
      "po_1:pofd_2"
    );
  });

  describe("purchaseOrderForceDeleteBlockerMessage", () => {
    it("allows an order nothing else names", () => {
      expect(purchaseOrderForceDeleteBlockerMessage(noBlockers)).toBeNull();
    });

    it("names every document that still holds the order", () => {
      const message = purchaseOrderForceDeleteBlockerMessage({
        shipments: [{ readableId: "SHP000002", status: "Draft" }],
        invoices: [{ readableId: "PI000003", status: "Voided" }],
        payments: [{ readableId: "PAY000004", status: "Posted" }]
      });
      expect(message).toContain("SHP000002 (Draft)");
      expect(message).toContain("PI000003 (Voided)");
      expect(message).toContain("PAY000004 (Posted)");
    });
  });

  describe("planReceiptReversal", () => {
    const at = {
      itemId: "item-1",
      locationId: "loc-1",
      trackedEntityId: null,
      projectId: null
    };
    const received = (
      quantity: number,
      over: Partial<ReceiptReceivedStock> = {}
    ): ReceiptReceivedStock => ({
      ...at,
      storageUnitId: "bin-a",
      receiptId: "rec-1",
      receiptReadableId: "RE000001",
      quantity,
      ...over
    });

    it("takes the stock back from the bin it was received into", () => {
      const plan = planReceiptReversal(
        [received(4)],
        [
          { ...at, storageUnitId: "bin-a", quantity: 10 },
          { ...at, storageUnitId: "bin-b", quantity: 50 }
        ]
      );
      expect(plan.short).toEqual([]);
      expect(plan.removals).toEqual([
        { ...at, storageUnitId: "bin-a", receiptId: "rec-1", quantity: 4 }
      ]);
    });

    it("follows stock put away into other bins, the fullest first", () => {
      const plan = planReceiptReversal(
        [received(10)],
        [
          { ...at, storageUnitId: "bin-a", quantity: 2 },
          { ...at, storageUnitId: "bin-b", quantity: 3 },
          { ...at, storageUnitId: "bin-c", quantity: 7 }
        ]
      );
      expect(plan.short).toEqual([]);
      expect(plan.removals.map((r) => [r.storageUnitId, r.quantity])).toEqual([
        ["bin-a", 2],
        ["bin-c", 7],
        ["bin-b", 1]
      ]);
    });

    it("never draws on another stripe or location", () => {
      const plan = planReceiptReversal(
        [received(3)],
        [
          { ...at, storageUnitId: "bin-a", projectId: "proj-1", quantity: 9 },
          { ...at, locationId: "loc-2", storageUnitId: "bin-a", quantity: 9 }
        ]
      );
      expect(plan.short).toEqual(["RE000001"]);
      expect(plan.removals).toEqual([]);
    });

    it("refuses a receipt whose stock was used, and books none of it", () => {
      const plan = planReceiptReversal(
        [received(4)],
        [{ ...at, storageUnitId: "bin-a", quantity: 1 }]
      );
      expect(plan.short).toEqual(["RE000001"]);
      expect(plan.removals).toEqual([]);
    });

    it("names the receipts whose stock was used", () => {
      expect(
        purchaseOrderForceDeleteUsedStockMessage(["RE000001", "RE000002"])
      ).toContain("RE000001, RE000002");
    });
  });

  describe("purchaseOrderForceDeleteApprovalRefusal", () => {
    const base = {
      status: "Pending",
      requestedBy: "requester",
      approverId: null,
      userId: "admin-1",
      approverIds: ["requester", "admin-1"]
    };

    it("lets another approver approve", () => {
      expect(purchaseOrderForceDeleteApprovalRefusal(base)).toBeNull();
    });

    it("refuses someone who is not an approver", () => {
      expect(
        purchaseOrderForceDeleteApprovalRefusal({ ...base, userId: "staff" })
      ).toMatch(/Only one of the account's Admins/);
    });

    it("refuses the Admin who asked while another can approve", () => {
      expect(
        purchaseOrderForceDeleteApprovalRefusal({
          ...base,
          userId: "requester"
        })
      ).toMatch(/another Admin must approve/);
    });

    it("lets the only approver approve their own request", () => {
      expect(
        purchaseOrderForceDeleteApprovalRefusal({
          ...base,
          approverIds: ["requester"],
          userId: "requester"
        })
      ).toBeNull();
    });

    it.each(["Executed", "Rejected", "Cancelled"])(
      "refuses a %s request",
      (status) => {
        expect(
          purchaseOrderForceDeleteApprovalRefusal({ ...base, status })
        ).toMatch(status.toLowerCase());
      }
    );
  });

  describe("purchaseOrderForceDeleteWithdrawRefusal", () => {
    const base = {
      status: "Pending",
      requestedBy: "requester",
      userId: "admin-1",
      isAdmin: true
    };

    it("lets any Admin reject, the requester included", () => {
      expect(
        purchaseOrderForceDeleteWithdrawRefusal({ ...base, intent: "reject" })
      ).toBeNull();
      expect(
        purchaseOrderForceDeleteWithdrawRefusal({
          ...base,
          intent: "reject",
          userId: "requester"
        })
      ).toBeNull();
    });

    it("lets only the requester cancel", () => {
      expect(
        purchaseOrderForceDeleteWithdrawRefusal({ ...base, intent: "cancel" })
      ).toMatch(/Only the Admin who asked/);
      expect(
        purchaseOrderForceDeleteWithdrawRefusal({
          ...base,
          intent: "cancel",
          userId: "requester"
        })
      ).toBeNull();
    });

    it("refuses a non-Admin", () => {
      expect(
        purchaseOrderForceDeleteWithdrawRefusal({
          ...base,
          intent: "reject",
          isAdmin: false
        })
      ).toMatch(/Only an Admin/);
    });
  });

  describe("isPurchaseOrderForceDeleteConfirmed", () => {
    it("matches the order number, ignoring case and spaces", () => {
      expect(
        isPurchaseOrderForceDeleteConfirmed(" po000123 ", "PO000123")
      ).toBe(true);
    });

    it("refuses another number or an empty confirmation", () => {
      expect(isPurchaseOrderForceDeleteConfirmed("PO000124", "PO000123")).toBe(
        false
      );
      expect(isPurchaseOrderForceDeleteConfirmed("", "")).toBe(false);
    });
  });

  describe("purchaseOrderForceDeleteRequestValidator", () => {
    it("needs a reason of at least ten characters", () => {
      expect(
        purchaseOrderForceDeleteRequestValidator.safeParse({
          intent: "request",
          reason: "typo",
          confirmation: "PO000123"
        }).success
      ).toBe(false);
      expect(
        purchaseOrderForceDeleteRequestValidator.safeParse({
          intent: "request",
          reason: "Wrong supplier and lines entered",
          confirmation: "PO000123"
        }).success
      ).toBe(true);
    });
  });
});

describe("receipt reversal: order quantities", () => {
  it("takes what the receipt received off each line, in the purchase unit", () => {
    expect(
      receivedAfterReceiptReversal(
        [
          { id: "l1", purchaseQuantity: 10, quantityReceived: 10 },
          { id: "l2", purchaseQuantity: 4, quantityReceived: 4 }
        ],
        [
          { lineId: "l1", receivedQuantity: 12, conversionFactor: 2 },
          { lineId: "l1", receivedQuantity: 4, conversionFactor: 2 },
          { lineId: null, receivedQuantity: 9, conversionFactor: 1 }
        ]
      )
    ).toEqual({ l1: { quantityReceived: 2, receivedComplete: false } });
  });

  it("never goes below zero", () => {
    expect(
      receivedAfterReceiptReversal(
        [{ id: "l1", purchaseQuantity: 5, quantityReceived: 1 }],
        [{ lineId: "l1", receivedQuantity: 3, conversionFactor: 1 }]
      )
    ).toEqual({ l1: { quantityReceived: 0, receivedComplete: false } });
  });

  it("projects the order status from received and invoiced lines", () => {
    const line = (
      purchaseOrderLineType: string,
      quantityReceived: number,
      quantityInvoiced: number
    ) => ({
      purchaseOrderLineType,
      purchaseQuantity: 5,
      quantityReceived,
      quantityInvoiced
    });
    expect(purchaseOrderStatusAfterReversal([line("Part", 5, 5)])).toBe(
      "Completed"
    );
    expect(purchaseOrderStatusAfterReversal([line("Part", 0, 5)])).toBe(
      "To Receive"
    );
    expect(purchaseOrderStatusAfterReversal([line("Part", 5, 0)])).toBe(
      "To Invoice"
    );
    expect(
      purchaseOrderStatusAfterReversal([
        line("Part", 0, 0),
        line("Service", 0, 5)
      ])
    ).toBe("To Receive and Invoice");
  });
});

describe("purchaseOrderPartNumberRefusal", () => {
  it("lets the lines' part numbers change only before the order waits for approval or is sent", () => {
    expect(
      purchaseOrderStatusType.filter(
        (status) => purchaseOrderPartNumberRefusal(status) === null
      )
    ).toEqual(["Draft", "Planned", "To Review", "Rejected"]);
    expect(purchaseOrderPartNumberRefusal(null)).toBeNull();
  });
});

describe("defaultPurchaseOrderSupplierParties", () => {
  // Rows as the batch reads return them: each supplier's own rows, in any order.
  it("gives each supplier read its own contact and location", () => {
    const parties = defaultPurchaseOrderSupplierParties({
      suppliers: [
        { id: "sup-1", purchasingContactId: "contact-1" },
        { id: "sup-2", purchasingContactId: null },
        { id: "sup-3", purchasingContactId: "contact-3" }
      ],
      shippings: [
        { supplierId: "sup-1", shippingSupplierLocationId: "loc-1b" },
        { supplierId: "sup-3", shippingSupplierLocationId: "loc-1a" }
      ],
      locations: [
        { id: "loc-1a", supplierId: "sup-1" },
        { id: "loc-2a", supplierId: "sup-2" },
        { id: "loc-1b", supplierId: "sup-1" },
        { id: "loc-3a", supplierId: "sup-3" },
        { id: "loc-3b", supplierId: "sup-3" }
      ]
    });

    expect([...parties]).toEqual([
      [
        "sup-1",
        { supplierContactId: "contact-1", supplierLocationId: "loc-1b" }
      ],
      ["sup-2", { supplierContactId: null, supplierLocationId: "loc-2a" }],
      ["sup-3", { supplierContactId: "contact-3", supplierLocationId: null }]
    ]);
  });
});

describe("withDefaultSupplierPrintFields", () => {
  const printed = {
    supplierName: "Acme",
    supplierAddressLine1: null,
    supplierCity: null,
    supplierCountryCode: null,
    supplierCountryName: null,
    supplierContactName: null,
    supplierContactEmail: null
  };
  const defaults = {
    address: {
      addressLine1: "1 Main St",
      addressLine2: null,
      city: "Springfield",
      stateProvince: "IL",
      postalCode: "62701",
      countryCode: "US",
      countryName: "United States"
    },
    contact: { fullName: "Pat Buyer", email: "pat@example.com" }
  };

  it("prints the supplier's default address and contact on an order with neither", () => {
    expect(
      withDefaultSupplierPrintFields(
        printed,
        { supplierContactId: null, supplierLocationId: null },
        defaults
      )
    ).toEqual({
      supplierName: "Acme",
      supplierAddressLine1: "1 Main St",
      supplierAddressLine2: null,
      supplierCity: "Springfield",
      supplierStateProvince: "IL",
      supplierPostalCode: "62701",
      supplierCountryCode: "US",
      supplierCountryName: "United States",
      supplierContactName: "Pat Buyer",
      supplierContactEmail: "pat@example.com"
    });
  });

  it("keeps what the order sets and fills only the missing part", () => {
    const ordered = {
      ...printed,
      supplierContactName: "Order Contact",
      supplierContactEmail: "order@example.com"
    };
    expect(
      withDefaultSupplierPrintFields(
        ordered,
        { supplierContactId: "contact-1", supplierLocationId: null },
        defaults
      )
    ).toEqual({
      ...ordered,
      supplierAddressLine1: "1 Main St",
      supplierAddressLine2: null,
      supplierCity: "Springfield",
      supplierStateProvince: "IL",
      supplierPostalCode: "62701",
      supplierCountryCode: "US",
      supplierCountryName: "United States"
    });
  });
});

// Outside processing lines go only on an order the supplier has not seen yet,
// for the same supplier and currency, and of the Outside Processing type:
// receipt posting reads the type to post the cost to the job.
describe("outsideProcessingTargetRefusal", () => {
  const expected = { supplierId: "sup_1", currencyCode: "USD" };
  const target = (
    over: Partial<Parameters<typeof outsideProcessingTargetRefusal>[0]> = {}
  ) => ({
    purchaseOrderId: "PO-2",
    status: "Draft",
    supplierId: "sup_1",
    currencyCode: "USD",
    purchaseOrderType: "Outside Processing",
    ...over
  });

  it.each(["Draft", "Planned"])("takes a %s order", (status) => {
    expect(
      outsideProcessingTargetRefusal(target({ status }), expected)
    ).toBeNull();
  });

  it.each(["To Receive", "Needs Approval", "Completed", "Closed"])(
    "refuses a %s order",
    (status) => {
      expect(outsideProcessingTargetRefusal(target({ status }), expected)).toBe(
        `PO-2 is ${status}. Outside processing lines go only on a Draft or Planned purchase order.`
      );
    }
  );

  it("refuses an order of another type", () => {
    expect(
      outsideProcessingTargetRefusal(
        target({ purchaseOrderType: "Purchase" }),
        expected
      )
    ).toBe("PO-2 is not an outside processing purchase order");
  });

  it("refuses an order for another supplier", () => {
    expect(
      outsideProcessingTargetRefusal(target({ supplierId: "sup_2" }), expected)
    ).toBe("PO-2 is for another supplier");
  });

  it("refuses an order in another currency", () => {
    expect(
      outsideProcessingTargetRefusal(target({ currencyCode: "EUR" }), expected)
    ).toBe("PO-2 is in EUR, not USD");
  });

  it("refuses an order it cannot find", () => {
    expect(outsideProcessingTargetRefusal(null, expected)).toBe(
      "Purchase order not found"
    );
  });
});

// Lines move only before the order goes to the supplier.
describe("purchaseOrderMoveSourceRefusal", () => {
  it("lets lines move off a Draft order", () => {
    expect(
      purchaseOrderMoveSourceRefusal({
        purchaseOrderId: "PO-1",
        status: "Draft"
      })
    ).toBeNull();
  });

  it("refuses an order the supplier has", () => {
    expect(
      purchaseOrderMoveSourceRefusal({
        purchaseOrderId: "PO-1",
        status: "To Receive"
      })
    ).toBe(
      "PO-1 is To Receive. Lines move only off a Draft or Planned purchase order."
    );
  });
});

// A shipment, receipt, invoice, non-conformance or return names the line under
// the order it is on, so a line another document names stays.
describe("purchaseOrderLineMoveRefusal", () => {
  const line = (
    over: Partial<Parameters<typeof purchaseOrderLineMoveRefusal>[0]> = {}
  ) => ({
    jobReadableId: "J-1",
    jobOperationId: "op_1",
    quantityShipped: 0,
    quantityReceived: 0,
    quantityInvoiced: 0,
    shipmentOrReceiptLines: 0,
    purchaseInvoiceLines: 0,
    nonConformanceLines: 0,
    purchaseReturnLines: 0,
    ...over
  });

  it("lets an outside processing line no document names move", () => {
    expect(purchaseOrderLineMoveRefusal(line())).toBeNull();
  });

  it("refuses a line with no job operation", () => {
    expect(purchaseOrderLineMoveRefusal(line({ jobOperationId: null }))).toBe(
      "Only an outside processing line can move to another purchase order"
    );
  });

  it.each([
    [
      { quantityShipped: 1 },
      "Job J-1 has a quantity shipped, received or invoiced on this purchase order"
    ],
    [
      { quantityReceived: 1 },
      "Job J-1 has a quantity shipped, received or invoiced on this purchase order"
    ],
    [
      { quantityInvoiced: 1 },
      "Job J-1 has a quantity shipped, received or invoiced on this purchase order"
    ],
    [
      { shipmentOrReceiptLines: 1 },
      "Job J-1 has a shipment or receipt line on this purchase order"
    ],
    [
      { purchaseInvoiceLines: 1 },
      "Job J-1 has a purchase invoice line on this purchase order"
    ],
    [
      { nonConformanceLines: 1 },
      "Job J-1 has a non-conformance on this purchase order"
    ],
    [
      { purchaseReturnLines: 1 },
      "Job J-1 has a purchase return line on this purchase order"
    ]
  ])("refuses a line with %o", (over, message) => {
    expect(purchaseOrderLineMoveRefusal(line(over))).toBe(message);
  });
});

describe("supplier quote messages", () => {
  it("distinguishes a cleared message from an omitted one", () => {
    for (const message of ["", "  ", undefined]) {
      const expected = message?.trim();
      expect(
        purchasingRfqFinalizeValidator.parse({ suppliers: [], message }).message
      ).toBe(expected);
      expect(
        supplierQuoteFinalizeValidator.parse({
          notification: "Email",
          supplierContact: "contact",
          message
        }).message
      ).toBe(expected);
    }
  });
  it("preserves the buyer's multiline message for bulk and individual sends", () => {
    const message = "Please quote by Friday.\nInclude shipping.";
    expect(
      purchasingRfqFinalizeValidator.parse({
        suppliers: [
          {
            supplierId: "supplier",
            rfqSupplierId: "invite",
            contactId: "contact"
          }
        ],
        message
      }).message
    ).toBe(message);
    expect(
      supplierQuoteFinalizeValidator.parse({
        notification: "Email",
        supplierContact: "contact",
        message
      }).message
    ).toBe(message);
  });
});
