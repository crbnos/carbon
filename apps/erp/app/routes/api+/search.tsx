// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { searchScope } from "~/routes/api+/search.server";

const logger = getLogger("erp", "search");

export type SearchResult = {
  id: number;
  entityType: string;
  entityId: string;
  title: string;
  description: string | null;
  link: string;
  tags: string[];
  metadata: Record<string, unknown>;
};

const RESULT_LIMIT = 20;

export type SearchResponse = {
  results: SearchResult[];
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { companyId, permissions } = await authorize(request);

  const url = new URL(request.url);
  const query = url.searchParams.get("q")?.trim();
  const typeFilter = url.searchParams.get("type")?.trim();

  if (!query || query.length < 2) {
    return Response.json({ results: [] } satisfies SearchResponse);
  }

  const { entityTypes, linkPatterns } = searchScope(
    permissions,
    companyId,
    typeFilter
  );

  if (entityTypes.length === 0) {
    return Response.json({ results: [] } satisfies SearchResponse);
  }

  const serviceRole = getCarbonServiceRole();

  try {
    const { data, error } = await serviceRole.rpc(
      "search_company_index_scoped",
      {
        p_company_id: companyId,
        p_query: query,
        p_entity_types: entityTypes,
        p_link_patterns: linkPatterns,
        p_limit: RESULT_LIMIT
      }
    );

    if (error) {
      logger.error("Search error", { error: error });
      return Response.json({ results: [] } satisfies SearchResponse);
    }

    return Response.json({
      results: (data ?? []) as SearchResult[]
    } satisfies SearchResponse);
  } catch (err) {
    logger.error("Search error", { error: err });
    return Response.json({ results: [] } satisfies SearchResponse);
  }
}
