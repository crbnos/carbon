// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  CONTRACTS_PAGING,
  CUSTOMER_STATUSES_PAGING,
  CUSTOMER_TYPES_PAGING,
  CUSTOMERS_PAGING,
  getBaseCatalog,
  getContracts,
  getCustomerStatuses,
  getCustomers,
  getCustomerTypes,
  getNoQuoteReasons,
  getPricingRules,
  getQuotes,
  getRentalAgreements,
  getReturnReasons,
  getSalesOrders,
  getSalesReturnOrders,
  getSalesRFQs,
  NO_QUOTE_REASONS_PAGING,
  PRICE_LIST_PAGING,
  PRICING_RULES_PAGING,
  QUOTES_PAGING,
  RENTAL_AGREEMENTS_PAGING,
  RETURN_REASONS_PAGING,
  resolvePriceList,
  SALES_ORDERS_PAGING,
  SALES_RETURN_ORDERS_PAGING,
  SALES_RFQS_PAGING
} from "~/modules/sales/sales.service";
import {
  CUSTOMER_PORTALS_PAGING,
  getCustomerPortals
} from "~/modules/shared/shared.service";
import { exportName } from "./export-names.server";
import type { ListDefinition } from "./index.server";
import { searchList } from "./index.server";

export const salesOrdersList = searchList({
  key: "sales-orders",
  gate: Permissions.Sales.SalesOrders.View,
  paging: SALES_ORDERS_PAGING,
  service: getSalesOrders,
  params: { status: "status", customerId: "customerId" },
  exportValues: {
    jobs: (row) =>
      ((row.jobs ?? []) as { jobId?: string | null }[])
        .map((job) => job.jobId)
        .join(", ")
  }
});

export const quotesList = searchList({
  key: "quotes",
  gate: Permissions.Sales.Quotes.View,
  paging: QUOTES_PAGING,
  service: getQuotes
});

export const salesRfqsList = searchList({
  key: "sales-rfqs",
  gate: Permissions.Sales.Rfqs.View,
  paging: SALES_RFQS_PAGING,
  service: getSalesRFQs
});

export const salesReturnOrdersList = searchList({
  key: "sales-return-orders",
  gate: Permissions.Sales.Returns.View,
  paging: SALES_RETURN_ORDERS_PAGING,
  service: getSalesReturnOrders,
  params: { status: "status", customerId: "customerId" },
  exportNames: { assignee: "person" },
  exportValues: {
    quantityReceived: (row) =>
      `${row.quantityReceived ?? 0} / ${row.quantityAuthorized ?? 0}`
  }
});

export const customersList = searchList({
  key: "customers",
  gate: Permissions.Sales.Customers.View,
  paging: CUSTOMERS_PAGING,
  service: getCustomers
});

/**
 * Service contracts and project contracts share one query; each billing
 * basis is its own list.
 */
export const contractsList = searchList({
  key: "contracts",
  gate: Permissions.Sales.ServiceContracts.View,
  paging: CONTRACTS_PAGING,
  service: getContracts,
  params: { billingBasis: () => "Schedule" }
});

export const projectContractsList = searchList({
  key: "project-contracts",
  gate: Permissions.Sales.ProjectContracts.View,
  paging: CONTRACTS_PAGING,
  service: getContracts,
  params: { billingBasis: () => "Project" }
});

export const rentalAgreementsList = searchList({
  key: "rental-agreements",
  gate: Permissions.Sales.RentalAgreements.View,
  paging: RENTAL_AGREEMENTS_PAGING,
  service: getRentalAgreements,
  exportValues: {
    units: (row) => `${row.onRentCount ?? 0} / ${row.lineCount ?? 0}`
  }
});

/**
 * With a customer, a customer type or `scope=all` (every customer) in the URL,
 * the list resolves that scope's prices; without one, it shows the base catalog.
 */
export const priceListList = {
  key: "price-list",
  gate: Permissions.Sales.PriceLists.View,
  ...PRICE_LIST_PAGING,
  query: async (
    client,
    companyId,
    { params, limit, cursor, exactCount, sorts, filters }
  ) => {
    const search = params.get("search") ?? undefined;
    const customerId = params.get("customerId") ?? undefined;
    const customerTypeId = params.get("customerTypeId") ?? undefined;
    const allCustomers = params.get("scope") === "all";
    const rawQuantity = Number(params.get("quantity") ?? "1");
    const quantity =
      Number.isFinite(rawQuantity) && rawQuantity >= 0 ? rawQuantity : 1;

    const result =
      customerId || customerTypeId || allCustomers
        ? await resolvePriceList(client, companyId, {
            customerId,
            customerTypeId,
            allCustomers,
            quantity,
            search,
            limit,
            cursor,
            exactCount,
            sorts,
            filters
          })
        : await getBaseCatalog(client, companyId, {
            search,
            limit,
            cursor,
            exactCount,
            sorts,
            filters
          });

    return result;
  }
} satisfies ListDefinition;

export const pricingRulesList = searchList({
  key: "pricing-rules",
  gate: Permissions.Sales.PricingRules.View,
  paging: PRICING_RULES_PAGING,
  service: getPricingRules,
  params: { search: (params) => params.get("search") ?? undefined },
  // The scopes join the names these lookups write; "All" when none is set.
  exportNames: {
    customerNames: { source: "customer", from: "customerIds" },
    customerTypeNames: { source: "customerType", from: "customerTypeIds" },
    itemPostingGroupName: {
      source: "itemPostingGroup",
      from: "itemPostingGroupId"
    },
    itemNames: { source: "item", from: "itemIds" }
  },
  exportValues: {
    customerScope: (row) =>
      joinScope(
        exportName(row, "customerNames"),
        exportName(row, "customerTypeNames")
      ),
    itemScope: (row) =>
      joinScope(
        exportName(row, "itemPostingGroupName"),
        exportName(row, "itemNames")
      ),
    // Plain ISO dates, as the background export writes every date.
    dates: (row) =>
      row.validFrom || row.validTo
        ? `${row.validFrom ?? "…"} – ${row.validTo ?? "…"}`
        : "Always"
  }
});

function joinScope(...names: (string | null)[]): string {
  const named = names.filter((name): name is string => name !== null);
  return named.length === 0 ? "All" : named.join(", ");
}

export const customerPortalsList = searchList({
  key: "customer-portals",
  gate: Permissions.Sales.Portals.View,
  paging: CUSTOMER_PORTALS_PAGING,
  service: getCustomerPortals
});

export const customerStatusesList = searchList({
  key: "customer-statuses",
  gate: Permissions.Sales.Statuses.View,
  paging: CUSTOMER_STATUSES_PAGING,
  service: getCustomerStatuses
});

export const customerTypesList = searchList({
  key: "customer-types",
  gate: Permissions.Sales.Types.View,
  paging: CUSTOMER_TYPES_PAGING,
  service: getCustomerTypes
});

export const noQuoteReasonsList = searchList({
  key: "no-quote-reasons",
  gate: Permissions.Sales.NoQuoteReasons.View,
  paging: NO_QUOTE_REASONS_PAGING,
  service: getNoQuoteReasons
});

export const returnReasonsList = searchList({
  key: "return-reasons",
  gate: Permissions.Sales.ReturnReasons.View,
  paging: RETURN_REASONS_PAGING,
  service: getReturnReasons
});

export const salesLists: Record<string, ListDefinition> = {
  [salesOrdersList.key]: salesOrdersList,
  [quotesList.key]: quotesList,
  [salesRfqsList.key]: salesRfqsList,
  [salesReturnOrdersList.key]: salesReturnOrdersList,
  [customersList.key]: customersList,
  [contractsList.key]: contractsList,
  [projectContractsList.key]: projectContractsList,
  [rentalAgreementsList.key]: rentalAgreementsList,
  [priceListList.key]: priceListList,
  [pricingRulesList.key]: pricingRulesList,
  [customerPortalsList.key]: customerPortalsList,
  [customerStatusesList.key]: customerStatusesList,
  [customerTypesList.key]: customerTypesList,
  [noQuoteReasonsList.key]: noQuoteReasonsList,
  [returnReasonsList.key]: returnReasonsList
};
