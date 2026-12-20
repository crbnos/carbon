// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type ExpandedClaims,
  holdsGate,
  type PageGate,
  pageOfUrl
} from "@carbon/database/access";

/**
 * The record links each `searchIndex` entity type opens (`search-config.ts`).
 * An item opens the page of its type, so it has one link per item page.
 * `tests/integration/platform/search-entity-links.test.ts` fails when the two disagree.
 */
export const ENTITY_LINKS: Record<string, readonly string[]> = {
  employee: ["/x/person/"],
  customer: ["/x/customer/"],
  supplier: ["/x/supplier/"],
  issue: ["/x/issue/"],
  gauge: ["/x/quality/gauges/"],
  item: [
    "/x/part/",
    "/x/material/",
    "/x/tool/",
    "/x/consumable/",
    "/x/service/"
  ],
  job: ["/x/job/"],
  purchaseOrder: ["/x/purchase-order/"],
  salesInvoice: ["/x/sales-invoice/"],
  purchaseInvoice: ["/x/purchase-invoice/"],
  quote: ["/x/quote/"],
  salesRfq: ["/x/sales-rfq/"],
  salesOrder: ["/x/sales-order/"],
  supplierQuote: ["/x/supplier-quote/"]
};

const likePrefix = (prefix: string) => `${prefix.replace(/[\\%_]/g, "\\$&")}%`;

/**
 * The entity types and record-link LIKE patterns a person may search. The search reads as the
 * service role, so these are the only gate; `search_company_index_scoped` applies them before its limit.
 */
export function searchScope(
  permissions: ExpandedClaims | null | undefined,
  companyId: string,
  typeFilter?: string
): { entityTypes: string[]; linkPatterns: string[] } {
  const entityTypes: string[] = [];
  const linkPatterns: string[] = [];
  for (const [entityType, links] of Object.entries(ENTITY_LINKS)) {
    if (typeFilter && typeFilter !== "all" && entityType !== typeFilter)
      continue;
    const open = links.filter((link) => {
      const page = pageOfUrl(`${link}$id`);
      return (
        !!page &&
        holdsGate(permissions, { [page]: "View" } as PageGate, companyId)
      );
    });
    if (open.length === 0) continue;
    entityTypes.push(entityType);
    linkPatterns.push(...open.map(likePrefix));
  }
  return { entityTypes, linkPatterns };
}
