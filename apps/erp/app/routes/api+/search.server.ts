// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type ExpandedClaims,
  holdsGate,
  pageGate,
  pageOfUrl
} from "@carbon/database/access";
import { path } from "~/utils/path";

const ID = "$id";
// The part of a record's link that comes before its id.
const prefixOf = (link: (id: string) => string) =>
  link(ID).slice(0, -ID.length);

/**
 * The record links each `searchIndex` entity type opens (`search-config.ts`).
 * An item opens the page of its type, so it has one link per item page.
 * `tests/integration/platform/search-entity-links.test.ts` fails when the two disagree.
 */
export const ENTITY_LINKS: Record<string, readonly string[]> =
  Object.fromEntries(
    Object.entries({
      employee: [path.to.person],
      customer: [path.to.customer],
      supplier: [path.to.supplier],
      issue: [path.to.issue],
      gauge: [path.to.gauge],
      item: [
        path.to.part,
        path.to.material,
        path.to.tool,
        path.to.consumable,
        path.to.service
      ],
      job: [path.to.job],
      purchaseOrder: [path.to.purchaseOrder],
      salesInvoice: [path.to.salesInvoice],
      purchaseInvoice: [path.to.purchaseInvoice],
      quote: [path.to.quote],
      salesRfq: [path.to.salesRfq],
      salesOrder: [path.to.salesOrder],
      supplierQuote: [path.to.supplierQuote]
    }).map(([entityType, links]) => [entityType, links.map(prefixOf)])
  );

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
      const page = pageOfUrl(`${link}${ID}`);
      return (
        !!page && holdsGate(permissions, pageGate(page, "View"), companyId)
      );
    });
    if (open.length === 0) continue;
    entityTypes.push(entityType);
    linkPatterns.push(...open.map(likePrefix));
  }
  return { entityTypes, linkPatterns };
}
