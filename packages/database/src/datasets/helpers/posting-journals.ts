// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { buildMemoJournal } from "../../build-memo-journal.ts";
import { buildPaymentJournal } from "../../build-payment-journal.ts";
import { accountTypeFromClass, credit, debit } from "../../ledger.ts";
import { EPSILON, round } from "../../precision.ts";
import {
  buildSalesPostingLines,
  type SalesPostingAccount
} from "../../sales-posting-amounts.ts";
import { currencies } from "../../seed-data.ts";
import { journalReference } from "../../utils.ts";
import type { AccountClass } from "../types.ts";

/**
 * The posting functions' journals, built from plain facts so tier 09 and the
 * validator derive the SAME lines. Base currency only: every seeded posted
 * document is USD at rate 1.
 */

export type PostingRole =
  | "receivablesAccount"
  | "payablesAccount"
  | "salesAccount"
  | "bankCashAccount"
  | "goodsReceivedNotInvoicedAccount"
  | "rawMaterialsAccount"
  | "finishedGoodsAccount"
  | "workInProgressAccount"
  | "inventoryAdjustmentVarianceAccount"
  | "maintenanceAccount"
  | "indirectCostAccount"
  | "costOfGoodsSoldAccount"
  | "scrapAccount"
  | "reasonAccount";

export type DefaultPostingRole = Exclude<PostingRole, "reasonAccount">;

/** The posting functions refuse a default of any other class. */
export const POSTING_ROLE_CLASS: Record<DefaultPostingRole, AccountClass> = {
  receivablesAccount: "Asset",
  payablesAccount: "Liability",
  salesAccount: "Revenue",
  bankCashAccount: "Asset",
  goodsReceivedNotInvoicedAccount: "Liability",
  rawMaterialsAccount: "Asset",
  finishedGoodsAccount: "Asset",
  workInProgressAccount: "Asset",
  inventoryAdjustmentVarianceAccount: "Expense",
  maintenanceAccount: "Expense",
  indirectCostAccount: "Expense",
  costOfGoodsSoldAccount: "Expense",
  scrapAccount: "Expense"
};

export type PostingSourceType =
  | "Sales Invoice"
  | "Purchase Invoice"
  | "Payment"
  | "Credit Memo"
  | "Debit Memo"
  | "Purchase Receipt"
  | "Sales Shipment"
  | "Sales Return Receipt"
  | "Purchase Return Shipment"
  | "Job Consumption"
  | "Inventory Adjustment";

export type PostingLine = {
  role: PostingRole;
  accountClass: AccountClass;
  description: string;
  /** Signed by the account's natural balance (lib/utils.ts debit/credit). */
  amount: number;
  quantity: number;
  documentType:
    | "Invoice"
    | "Payment"
    | "Memo"
    | "Receipt"
    | "Sales Shipment"
    | "Return Order"
    | "Inventory Adjustment"
    | "Inventory Count"
    | "Job Consumption"
    | "Maintenance Consumption"
    | "Scrap";
  documentLineReference?: string | null;
  accrual?: boolean;
  group: number;
};

export type PostingJournal = {
  sourceType: PostingSourceType;
  description: string;
  lines: PostingLine[];
};

/** A positive amount debits an Asset/Expense account and credits the others. */
export function signedNet(
  lines: readonly { accountClass: AccountClass; amount: number }[]
): number {
  return round(
    lines.reduce(
      (net, line) =>
        net + debit(accountTypeFromClass(line.accountClass), line.amount),
      0
    )
  );
}

export function postingImbalance(journal: PostingJournal): number {
  return signedNet(journal.lines);
}

export function isBalanced(journal: PostingJournal): boolean {
  return Math.abs(postingImbalance(journal)) <= EPSILON;
}

function roleLine(
  role: DefaultPostingRole,
  line: Omit<PostingLine, "role" | "accountClass">
): PostingLine {
  return { role, accountClass: POSTING_ROLE_CLASS[role], ...line };
}

/** resolveInventoryAccount (get-posting-group.ts) plus post-receipt's Non-Inventory branch. */
export function inventoryRoleFor(item: {
  replenishmentSystem: string | null;
  itemTrackingType: string | null;
}): {
  role: DefaultPostingRole;
  description: string;
} {
  if (item.itemTrackingType === "Non-Inventory") {
    return {
      role: "indirectCostAccount",
      description: "Indirect Cost Account"
    };
  }
  return item.replenishmentSystem === "Make" ||
    item.replenishmentSystem === "Buy and Make"
    ? { role: "finishedGoodsAccount", description: "Finished Goods Account" }
    : { role: "rawMaterialsAccount", description: "Raw Materials Account" };
}

const pseudoAccount = (role: DefaultPostingRole): SalesPostingAccount => ({
  id: role,
  class: POSTING_ROLE_CLASS[role],
  active: true,
  isGroup: false,
  companyGroupId: "group"
});

/** post-sales-invoice, sales-order lines: the charge rows only (COGS rides on the shipment). */
export function salesInvoiceJournal(args: {
  invoiceReadableId: string;
  documentId: string;
  lines: { quantity: number; unitPrice: number; salesOrderLineId: string }[];
}): PostingJournal {
  const lines: PostingLine[] = [];
  args.lines.forEach((line, group) => {
    const built = buildSalesPostingLines({
      line: {
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        invoiceLineType: "Part"
      },
      context: {
        companyId: "",
        companyGroupId: "group",
        documentId: args.documentId,
        documentLineReference: journalReference.to.salesInvoice(
          line.salesOrderLineId
        ),
        journalLineReference: ""
      },
      accounts: {
        receivables: pseudoAccount("receivablesAccount"),
        sales: pseudoAccount("salesAccount")
      },
      metadata: {
        customerTypeId: null,
        itemPostingGroupId: null,
        itemId: null,
        locationId: null,
        costCenterId: null,
        fixedAssetClassId: null
      }
    });
    for (const builtLine of built.lines) {
      const role = builtLine.accountId as DefaultPostingRole;
      lines.push(
        roleLine(role, {
          description: builtLine.description,
          amount: builtLine.amount,
          quantity: builtLine.quantity,
          documentType: "Invoice",
          documentLineReference: builtLine.documentLineReference,
          group
        })
      );
    }
  });
  return {
    sourceType: "Sales Invoice",
    description: `Sales Invoice ${args.invoiceReadableId}`,
    lines
  };
}

/**
 * post-purchase-invoice, PO lines. Seeded invoices bill at the receipt price, so
 * there is no price variance to split.
 */
export function purchaseInvoiceJournal(args: {
  invoiceReadableId: string;
  lines: {
    quantity: number;
    unitCost: number;
    purchaseOrderLineId: string;
    receivedQuantity: number;
    receiptUnitCost: number | null;
  }[];
}): PostingJournal {
  const lines: PostingLine[] = [];
  let group = 0;
  for (const line of args.lines) {
    const reference = journalReference.to.purchaseInvoice(
      line.purchaseOrderLineId
    );
    const reversed = Math.max(
      0,
      Math.min(line.quantity, line.receivedQuantity)
    );
    if (reversed > 0) {
      const receiptCost = reversed * (line.receiptUnitCost ?? line.unitCost);
      if (Math.abs(receiptCost - reversed * line.unitCost) > 0.005) {
        throw new Error(
          `Seed: purchase invoice ${args.invoiceReadableId} bills a received line away from its receipt price`
        );
      }
      lines.push(
        roleLine("goodsReceivedNotInvoicedAccount", {
          description: "GR/IR Clearing",
          amount: round(debit("liability", receiptCost)),
          quantity: round(reversed),
          documentType: "Invoice",
          documentLineReference: reference,
          group
        }),
        roleLine("payablesAccount", {
          description: "Accounts Payable",
          amount: round(credit("liability", receiptCost)),
          quantity: round(reversed),
          documentType: "Invoice",
          documentLineReference: reference,
          group
        })
      );
      group++;
    }
    const accrued = line.quantity - reversed;
    if (accrued > 0) {
      const accrualCost = accrued * line.unitCost;
      lines.push(
        roleLine("goodsReceivedNotInvoicedAccount", {
          description: "GR/IR Clearing",
          accrual: true,
          amount: round(debit("liability", accrualCost)),
          quantity: round(accrued),
          documentType: "Invoice",
          documentLineReference: reference,
          group
        }),
        roleLine("payablesAccount", {
          description: "Accounts Payable",
          accrual: true,
          amount: round(credit("liability", accrualCost)),
          quantity: round(accrued),
          documentType: "Invoice",
          documentLineReference: reference,
          group
        })
      );
      group++;
    }
  }
  return {
    sourceType: "Purchase Invoice",
    description: `Purchase Invoice ${args.invoiceReadableId}`,
    lines
  };
}

/** The void branch of post-{sales,purchase}-invoice: every line negated, same references. */
export function voidJournal(
  journal: PostingJournal,
  invoiceReadableId: string
): PostingJournal {
  return {
    sourceType: journal.sourceType,
    description: `VOID ${journal.sourceType} ${invoiceReadableId}`,
    lines: journal.lines.map((line) => ({
      ...line,
      description: `VOID: ${line.description}`,
      amount: -line.amount,
      quantity: -line.quantity
    }))
  };
}

/** post-payment's buildPaymentJournal: cash against the control account, one reference. */
export function paymentJournal(args: {
  paymentReadableId: string;
  documentId: string;
  type: "Receipt" | "Disbursement";
  amount: number;
  applies: { targetId: string; amount: number }[];
}): PostingJournal {
  const isAR = args.type === "Receipt";
  const control: DefaultPostingRole = isAR
    ? "receivablesAccount"
    : "payablesAccount";
  const applied = args.applies.reduce((sum, a) => sum + a.amount, 0);
  const built = buildPaymentJournal({
    paymentId: args.documentId,
    companyId: "",
    isAR,
    cashIn: isAR,
    totalAmount: args.amount,
    exchangeRate: 1,
    bankAccount: "bankCashAccount",
    journalLineReference: "",
    applications: args.applies.map((apply) => ({
      targetSalesInvoiceId: isAR ? apply.targetId : null,
      targetPurchaseInvoiceId: isAR ? null : apply.targetId,
      sourceAmount: apply.amount,
      sourcePaymentId: null,
      fxGainLossAmount: 0,
      appliedAmount: apply.amount,
      discountAmount: 0,
      writeOffAmount: 0,
      targetExchangeRate: 1,
      sourceExchangeRate: 1
    })),
    newOnAccountBase: round(args.amount - applied),
    // The seed's USD row, which bootstrap writes as the datasets' currency.
    currencyDecimals: currencies.find((currency) => currency.code === "USD")!
      .decimalPlaces,
    accounts: {
      controlAccountId: control,
      discountAccountId: null,
      writeOffAccountId: null,
      fxGainAccountId: null,
      fxLossAccountId: null,
      // Every application stores no FX, so none leaves a rounding line.
      roundingAccountId: null
    }
  });
  return {
    sourceType: "Payment",
    description: `Payment ${args.paymentReadableId}`,
    lines: built.lines.map((line) =>
      roleLine(line.accountId as DefaultPostingRole, {
        description: line.description,
        amount: line.amount,
        quantity: line.quantity,
        documentType: "Payment",
        documentLineReference: line.documentLineReference,
        group: 0
      })
    )
  };
}

/** post-memo's buildMemoJournal, two-line shape (no return-shipment carried cost). */
export function memoJournal(args: {
  memoReadableId: string;
  documentId: string;
  direction: "Credit" | "Debit";
  isAR: boolean;
  amount: number;
  reasonAccountClass: AccountClass;
}): PostingJournal {
  const control: DefaultPostingRole = args.isAR
    ? "receivablesAccount"
    : "payablesAccount";
  const built = buildMemoJournal({
    memoId: args.documentId,
    companyId: "",
    isAR: args.isAR,
    direction: args.direction,
    amount: args.amount,
    exchangeRate: 1,
    journalLineReference: "",
    controlAccountId: control,
    reasonAccountId: "reasonAccount",
    reasonAccountClass: args.reasonAccountClass
  });
  return {
    sourceType: args.direction === "Credit" ? "Credit Memo" : "Debit Memo",
    description: `${args.direction} Memo ${args.memoReadableId}`,
    lines: built.lines.map((line) =>
      line.accountId === "reasonAccount"
        ? {
            role: "reasonAccount",
            accountClass: args.reasonAccountClass,
            description: line.description,
            amount: line.amount,
            quantity: line.quantity,
            documentType: "Memo",
            group: 0
          }
        : roleLine(control, {
            description: line.description,
            amount: line.amount,
            quantity: line.quantity,
            documentType: "Memo",
            group: 0
          })
    )
  };
}

/** post-receipt, purchase-order branch: DR inventory (or indirect cost) / CR GR/IR at receipt cost. */
export function receiptJournal(args: {
  receiptReadableId: string;
  lines: {
    quantity: number;
    cost: number;
    purchaseOrderLineId: string;
    replenishmentSystem: string | null;
    itemTrackingType: string | null;
  }[];
}): PostingJournal {
  const lines: PostingLine[] = [];
  args.lines.forEach((line, group) => {
    const inventory = inventoryRoleFor(line);
    const reference = journalReference.to.receipt(line.purchaseOrderLineId);
    lines.push(
      roleLine(inventory.role, {
        description: inventory.description,
        amount: round(debit("asset", line.cost)),
        quantity: round(line.quantity),
        documentType: "Receipt",
        documentLineReference: reference,
        group
      }),
      roleLine("goodsReceivedNotInvoicedAccount", {
        description: "Goods Received Not Invoiced",
        amount: round(credit("liability", line.cost)),
        quantity: round(line.quantity),
        documentType: "Receipt",
        documentLineReference: reference,
        group
      })
    );
  });
  return {
    sourceType: "Purchase Receipt",
    description: `Purchase Receipt ${args.receiptReadableId}`,
    lines
  };
}

/** post-shipment, sales-order branch: DR COGS / CR inventory at the consumed cost. */
export function shipmentJournal(args: {
  shipmentReadableId: string;
  lines: {
    quantity: number;
    cost: number;
    shipmentLineId: string;
    replenishmentSystem: string | null;
    itemTrackingType: string | null;
  }[];
}): PostingJournal {
  const lines: PostingLine[] = [];
  args.lines.forEach((line, group) => {
    const inventory = inventoryRoleFor(line);
    const reference = journalReference.to.shipment(line.shipmentLineId);
    lines.push(
      roleLine("costOfGoodsSoldAccount", {
        description: "Cost of Goods Sold",
        amount: round(debit("expense", line.cost)),
        quantity: round(line.quantity),
        documentType: "Sales Shipment",
        documentLineReference: reference,
        group
      }),
      roleLine(inventory.role, {
        description: inventory.description,
        amount: round(credit("asset", line.cost)),
        quantity: round(line.quantity),
        documentType: "Sales Shipment",
        documentLineReference: reference,
        group
      })
    );
  });
  return {
    sourceType: "Sales Shipment",
    description: `Sales Shipment ${args.shipmentReadableId}`,
    lines
  };
}

// The stock ledger, journal header and journal lines use different document
// types. In particular, return lines name the receipt or shipment they follow.
const MOVEMENT_POSTINGS = {
  "Inventory Receipt": {
    sourceType: "Inventory Adjustment",
    documentType: "Inventory Adjustment",
    offset: "inventoryAdjustmentVarianceAccount",
    description: "Inventory Adjustment"
  },
  "Inventory Count": {
    sourceType: "Inventory Adjustment",
    documentType: "Inventory Count",
    offset: "inventoryAdjustmentVarianceAccount",
    description: "Inventory Adjustment"
  },
  "Sales Return Receipt": {
    sourceType: "Sales Return Receipt",
    documentType: "Receipt",
    offset: "costOfGoodsSoldAccount",
    description: "Cost of Goods Sold"
  },
  "Purchase Return Shipment": {
    sourceType: "Purchase Return Shipment",
    documentType: "Return Order",
    offset: "goodsReceivedNotInvoicedAccount",
    description: "Goods Received Not Invoiced"
  },
  "Job Consumption": {
    sourceType: "Job Consumption",
    documentType: "Job Consumption",
    offset: "workInProgressAccount",
    description: "WIP Account"
  },
  "Maintenance Consumption": {
    sourceType: "Inventory Adjustment",
    documentType: "Maintenance Consumption",
    offset: "maintenanceAccount",
    description: "Maintenance Expense"
  }
} as const;

/** Stock movements carry signed quantities and extended costs. Journal lines
 * keep the absolute quantity and sign each amount by its account's class. */
export function movementJournal(args: {
  documentType: keyof typeof MOVEMENT_POSTINGS;
  documentLineReference?: string;
  quantity: number;
  cost: number;
  replenishmentSystem: string | null;
  itemTrackingType: string | null;
}): PostingJournal {
  const posting = MOVEMENT_POSTINGS[args.documentType];
  const inventory = inventoryRoleFor(args);
  const cost = round(args.cost);
  const shared = {
    quantity: round(Math.abs(args.quantity)),
    documentType: posting.documentType,
    documentLineReference: args.documentLineReference,
    group: 0
  };
  const stock = roleLine(inventory.role, {
    ...shared,
    description: inventory.description,
    amount: debit(
      accountTypeFromClass(POSTING_ROLE_CLASS[inventory.role]),
      cost
    )
  });
  const offset = roleLine(posting.offset, {
    ...shared,
    description: posting.description,
    amount: credit(
      accountTypeFromClass(POSTING_ROLE_CLASS[posting.offset]),
      cost
    )
  });
  const offsetFirst =
    args.documentType === "Purchase Return Shipment" ||
    (args.documentType === "Job Consumption" && args.quantity < 0);
  return {
    sourceType: posting.sourceType,
    description: args.documentType,
    lines: offsetFirst ? [offset, stock] : [stock, offset]
  };
}

/** post-inventory-adjustment's Scrap (bookAdjustment): CR inventory / DR the scrap account at the relieved cost. */
export function scrapJournal(args: {
  description: string;
  quantity: number;
  cost: number;
  replenishmentSystem: string | null;
  itemTrackingType: string | null;
}): PostingJournal {
  const inventory = inventoryRoleFor(args);
  return {
    sourceType: "Inventory Adjustment",
    description: args.description,
    lines: [
      roleLine(inventory.role, {
        description: inventory.description,
        amount: round(credit("asset", args.cost)),
        quantity: round(args.quantity),
        documentType: "Scrap",
        group: 0
      }),
      roleLine("scrapAccount", {
        description: "Scrap Account",
        amount: round(debit("expense", args.cost)),
        quantity: round(args.quantity),
        documentType: "Scrap",
        group: 0
      })
    ]
  };
}

/** calculateCOGS for a FIFO item. Mutates `remaining`. */
export function consumeFifo(
  layers: { quantity: number; cost: number; remaining: number }[],
  quantity: number,
  fallbackUnitCost: number
): number {
  let toConsume = quantity;
  let total = 0;
  for (const layer of layers) {
    if (toConsume <= 0) break;
    if (layer.remaining <= 0) continue;
    const unitCost = layer.quantity > 0 ? layer.cost / layer.quantity : 0;
    const take = Math.min(toConsume, layer.remaining);
    total += take * unitCost;
    layer.remaining -= take;
    toConsume -= take;
  }
  if (toConsume > 0) total += toConsume * fallbackUnitCost;
  return total;
}

/** A time entry's journal line: which of the two accounts, and its amount. */
export type ServiceJobTimeLine = {
  account: "coverage" | "laborAbsorption";
  description: string;
  /** Both accounts are Expense: a debit is positive. */
  amount: number;
};

/**
 * post-service-job `post-time` (`buildServiceTimeCostGroups`) for one closed
 * time entry: Dr the coverage account / Cr labor absorption at hours × the
 * entry's cost rate. No lines when the entry costs nothing.
 */
export function serviceJobTimeJournal(args: {
  serviceJobReadableId: string;
  coverage: "Billable" | "Warranty" | "Contract";
  unitCost: number;
  hours: number;
}): { description: string; lines: ServiceJobTimeLine[] } {
  const cost = round(args.hours * args.unitCost);
  const description = `Service Job Time ${args.serviceJobReadableId}`;
  if (cost <= EPSILON) return { description, lines: [] };
  return {
    description,
    lines: [
      {
        account: "coverage",
        description:
          args.coverage === "Warranty" ? "Warranty Expense" : "Cost of Service",
        amount: debit("expense", cost)
      },
      {
        account: "laborAbsorption",
        description: "Labor Absorption",
        amount: credit("expense", cost)
      }
    ]
  };
}
