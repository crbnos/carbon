// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { indexBy, indexByMapped, pluckUnique } from "@carbon/utils/arrays";
import {
  getLeases,
  getPurchaseOrders,
  getPurchaseReturnOrders,
  getPurchasingRFQs,
  getSupplierQuotes,
  getSupplierReportContacts,
  getSupplierStages,
  getSuppliers,
  getSupplierTypes,
  LEASES_PAGING,
  PURCHASE_ORDERS_PAGING,
  PURCHASE_RETURN_ORDERS_PAGING,
  PURCHASING_RFQS_PAGING,
  SUPPLIER_QUOTES_PAGING,
  SUPPLIER_STAGES_PAGING,
  SUPPLIER_TYPES_PAGING,
  SUPPLIERS_PAGING
} from "~/modules/purchasing/purchasing.service";
import type { SupplierReportContacts } from "~/modules/purchasing/types";
import { SUPPLIER_EXPORT_VALUES } from "~/modules/purchasing/ui/Supplier/supplier-list-export";
import type { ListDefinition, ListRowsContext } from "./index.server";
import { searchList } from "./index.server";

// The purchasing lists. Each entry follows `sales.server.ts`.
// Material Planning (`purchasing+/planning`) is not registered: its query
// needs the location the loader resolves from the user's defaults.

export const purchaseOrdersList = searchList({
  key: "purchase-orders",
  gate: Permissions.Purchasing.PurchaseOrders.View,
  paging: PURCHASE_ORDERS_PAGING,
  service: getPurchaseOrders,
  params: { status: "status", supplierId: "supplierId" },
  exportNames: {
    shippingMethodId: "shippingMethod",
    paymentTermId: "paymentTerm",
    updatedBy: "person"
  },
  exportValues: {
    received: (row) =>
      (row.receivableQuantity ?? 0) > 0
        ? `${row.receivedQuantity ?? 0}/${row.receivableQuantity}`
        : null,
    assignee: (row) => row.assigneeFullName,
    createdBy: (row) => row.createdByFullName
  }
});

export const supplierQuotesList = searchList({
  key: "supplier-quotes",
  gate: Permissions.Purchasing.SupplierQuotes.View,
  paging: SUPPLIER_QUOTES_PAGING,
  service: getSupplierQuotes
});

export const purchasingRfqsList = searchList({
  key: "purchasing-rfqs",
  gate: Permissions.Purchasing.Rfqs.View,
  paging: PURCHASING_RFQS_PAGING,
  service: getPurchasingRFQs
});

export const purchaseReturnOrdersList = searchList({
  key: "purchase-return-orders",
  gate: Permissions.Purchasing.Returns.View,
  paging: PURCHASE_RETURN_ORDERS_PAGING,
  service: getPurchaseReturnOrders,
  params: { status: "status", supplierId: "supplierId" },
  exportNames: { assignee: "person" },
  exportValues: {
    quantityShipped: (row) =>
      `${row.quantityShipped ?? 0} / ${row.quantityAuthorized ?? 0}`
  }
});

export const supplierStagesList = searchList({
  key: "supplier-stages",
  gate: Permissions.Purchasing.SupplierStages.View,
  paging: SUPPLIER_STAGES_PAGING,
  service: getSupplierStages
});

export const supplierTypesList = {
  key: "supplier-types",
  gate: Permissions.Purchasing.Types.View,
  ...SUPPLIER_TYPES_PAGING,
  // The list has no column filters: the loader never passed them.
  query: (client, companyId, { params, limit, cursor, exactCount, sorts }) =>
    getSupplierTypes(client, companyId, {
      search: params.get("search"),
      limit,
      cursor,
      exactCount,
      sorts
    })
} satisfies ListDefinition;

/** The report contacts (purchasing, invoice, shipping) of each supplier: the
 *  suppliers view has none. */
export async function withSupplierReportContacts<
  T extends { id: string | null }
>(suppliers: T[], { client, companyId }: ListRowsContext) {
  const supplierIds = pluckUnique(suppliers, (s) => s.id);
  const [purchasingRes, paymentRes, shippingRes] =
    await getSupplierReportContacts(client, companyId, supplierIds);
  // A failed lookup fails the page: a blank contact column would read as
  // "none".
  for (const result of [purchasingRes, paymentRes, shippingRes]) {
    if (result.error) throw result.error;
  }

  const purchasingBySupplierId = indexByMapped(
    purchasingRes.data,
    (r) => r.id,
    (r) => r.purchasingContact
  );
  const paymentBySupplierId = indexBy(paymentRes.data, (r) => r.supplierId);
  const shippingBySupplierId = indexBy(shippingRes.data, (r) => r.supplierId);

  return suppliers.map((supplier) => {
    const reportContacts: SupplierReportContacts = {
      purchasingContact: purchasingBySupplierId.get(supplier.id!) ?? null,
      payment: paymentBySupplierId.get(supplier.id!) ?? null,
      shipping: shippingBySupplierId.get(supplier.id!) ?? null
    };
    return { ...supplier, reportContacts };
  });
}

export const suppliersList = searchList({
  key: "suppliers",
  gate: Permissions.Purchasing.Suppliers.View,
  paging: SUPPLIERS_PAGING,
  service: getSuppliers,
  params: { type: "type", status: "status" },
  rows: withSupplierReportContacts,
  exportValues: SUPPLIER_EXPORT_VALUES
});

export const leasesList = searchList({
  key: "leases",
  gate: Permissions.Purchasing.Leases.View,
  paging: LEASES_PAGING,
  service: getLeases
});

export const purchasingLists: Record<string, ListDefinition> = {
  [purchaseOrdersList.key]: purchaseOrdersList,
  [supplierQuotesList.key]: supplierQuotesList,
  [purchasingRfqsList.key]: purchasingRfqsList,
  [purchaseReturnOrdersList.key]: purchaseReturnOrdersList,
  [supplierStagesList.key]: supplierStagesList,
  [supplierTypesList.key]: supplierTypesList,
  [suppliersList.key]: suppliersList,
  [leasesList.key]: leasesList
};
