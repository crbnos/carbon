// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { datetime } from "@carbon/utils/datetime";
import {
  CHARGES_PAGING,
  getCharges,
  getInvoiceLineGlCodes,
  getMemos,
  getPayments,
  getPurchaseInvoices,
  getReimbursements,
  getSalesInvoiceCustomerNames,
  getSalesInvoices,
  MEMOS_PAGING,
  PAYMENTS_PAGING,
  PURCHASE_INVOICES_PAGING,
  REIMBURSEMENTS_PAGING,
  SALES_INVOICES_PAGING
} from "~/modules/invoicing/invoicing.service";
import { salesInvoiceState } from "~/modules/invoicing/invoicing.utils";
import type { Filter } from "../query";
import type { ListDefinition, ListRowsContext } from "./index.server";
import { searchList } from "./index.server";

// The "Counterparty" column filter spans two columns (customerId OR
// supplierId), so the payments and memos lists take it out of the generic
// filters and hand it to the service, which applies it as an OR.
function splitCounterpartyFilter(filters: Filter[] = []) {
  const counterpartyIds = filters
    .filter((f) => f.column === "counterparty")
    .flatMap((f) => (f.value ?? "").split(","))
    .filter(Boolean);
  return {
    counterpartyIds: counterpartyIds.length > 0 ? counterpartyIds : null,
    filters: filters.filter((f) => f.column !== "counterparty")
  };
}

// The status filter of the payment, memo, charge and reimbursement lists.
type DocumentStatus = "Draft" | "Posted" | "Voided";

async function withSalesInvoiceCustomerNames<T extends { id: string | null }>(
  rows: T[],
  { client, companyId }: ListRowsContext
) {
  const invoiceIds = rows.flatMap((row) => (row.id ? [row.id] : []));
  if (!invoiceIds.length) return rows;

  const { data, error } = await getSalesInvoiceCustomerNames(
    client,
    companyId,
    invoiceIds
  );
  if (error) throw error;

  const names = new Map((data ?? []).map((row) => [row.id, row]));
  return rows.map((row) => ({
    ...row,
    customerName: names.get(row.id!)?.customerName ?? null,
    invoiceCustomerName: names.get(row.id!)?.invoiceCustomerName ?? null
  }));
}

async function withInvoiceGlCodes<T extends { id: string | null }>(
  rows: T[],
  { client, companyId }: ListRowsContext,
  invoiceType: "sales" | "purchase"
) {
  const invoiceIds = rows.flatMap((row) => (row.id ? [row.id] : []));
  if (!invoiceIds.length) return rows.map((row) => ({ ...row, glCodes: null }));

  const { data, error } = await getInvoiceLineGlCodes(
    client,
    companyId,
    invoiceType,
    invoiceIds
  );
  if (error) throw error;

  const codes = new Map((data ?? []).map((row) => [row.id, row.glCodes]));
  return rows.map((row) => ({
    ...row,
    glCodes: codes.get(row.id!) ?? null
  }));
}

export const salesInvoicesList = searchList({
  key: "sales-invoices",
  gate: { "invoicing.salesInvoices": "View" },
  paging: SALES_INVOICES_PAGING,
  service: getSalesInvoices,
  params: { customerId: "customerId" },
  rows: async (rows, context) => {
    // Each invoice's state at the server's time, as its own page decides it.
    const asOf = datetime.timestamp();
    const withState = rows.map((row) => ({
      ...row,
      state: salesInvoiceState(row, asOf)
    }));
    return withInvoiceGlCodes(
      await withSalesInvoiceCustomerNames(withState, context),
      context,
      "sales"
    );
  },
  // The Customer columns hold ids; the file gets the authorized invoice names.
  exportValues: {
    customerId: (row) => row.customerName,
    invoiceCustomerId: (row) => row.invoiceCustomerName,
    glCodes: (row) => row.glCodes
  }
});

export const purchaseInvoicesList = searchList({
  key: "purchase-invoices",
  gate: { "invoicing.purchaseInvoices": "View" },
  paging: PURCHASE_INVOICES_PAGING,
  service: getPurchaseInvoices,
  params: { supplierId: "supplierId" },
  rows: (rows, context) => withInvoiceGlCodes(rows, context, "purchase"),
  exportValues: {
    glCodes: (row) => row.glCodes
  }
});

export const paymentsList = {
  key: "payments",
  gate: { "invoicing.payments": "View" },
  ...PAYMENTS_PAGING,
  query: (
    client,
    companyId,
    { params, limit, cursor, exactCount, sorts, filters }
  ) => {
    const split = splitCounterpartyFilter(filters);
    return getPayments(client, companyId, {
      search: params.get("search"),
      paymentType: params.get("paymentType") as
        | "Receipt"
        | "Disbursement"
        | null,
      status: params.get("status") as DocumentStatus | null,
      customerId: params.get("customerId"),
      supplierId: params.get("supplierId"),
      counterpartyIds: split.counterpartyIds,
      limit,
      cursor,
      exactCount,
      sorts,
      filters: split.filters
    });
  }
} satisfies ListDefinition;

// Accounts Receivable (customer memos) and Accounts Payable (supplier memos)
// read the same `memo` table, scoped by party.
function memosQuery(party: "customer" | "supplier") {
  return (
    ...[
      client,
      companyId,
      { params, limit, cursor, exactCount, sorts, filters }
    ]: Parameters<ListDefinition["query"]>
  ) => {
    const split = splitCounterpartyFilter(filters);
    return getMemos(client, companyId, {
      search: params.get("search"),
      direction: params.get("direction") as "Credit" | "Debit" | null,
      status: params.get("status") as DocumentStatus | null,
      party,
      counterpartyIds: split.counterpartyIds,
      limit,
      cursor,
      exactCount,
      sorts,
      filters: split.filters
    });
  };
}

export const creditMemosList = {
  key: "credit-memos",
  gate: { "invoicing.creditMemos": "View" },
  ...MEMOS_PAGING,
  query: memosQuery("customer")
} satisfies ListDefinition;

export const supplierCreditsList = {
  key: "supplier-credits",
  gate: { "invoicing.supplierCredits": "View" },
  ...MEMOS_PAGING,
  query: memosQuery("supplier")
} satisfies ListDefinition;

export const chargesList = searchList({
  key: "charges",
  gate: { "invoicing.charges": "View" },
  paging: CHARGES_PAGING,
  service: getCharges,
  params: { type: "type", status: "status" }
});

export const reimbursementsList = searchList({
  key: "reimbursements",
  gate: { "invoicing.reimbursements": "View" },
  paging: REIMBURSEMENTS_PAGING,
  service: getReimbursements,
  params: { status: "status", employeeId: "employeeId" }
});

/** The invoicing lists. Each entry follows `sales.server.ts`. */
export const invoicingLists: Record<string, ListDefinition> = {
  [salesInvoicesList.key]: salesInvoicesList,
  [purchaseInvoicesList.key]: purchaseInvoicesList,
  [paymentsList.key]: paymentsList,
  [creditMemosList.key]: creditMemosList,
  [supplierCreditsList.key]: supplierCreditsList,
  [chargesList.key]: chargesList,
  [reimbursementsList.key]: reimbursementsList
};
