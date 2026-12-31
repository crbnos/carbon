// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { generateDownloadToken } from "@carbon/auth/download-token.server";
import { Permissions } from "@carbon/database/access";
import { ERP_URL } from "@carbon/env";
import {
  DOCUMENTS_PAGING,
  getDocuments,
  RECENT_DOCUMENTS_PAGING
} from "~/modules/documents/documents.service";
import type { Document } from "~/modules/documents/types";
import { path } from "~/utils/path";
import type { ListDefinition, ListRowsContext } from "./index.server";

// `?q=` picks the view: `starred`, `recent`, `trash`, `my` or none (all).
// `my` is the reader's own uploads.
// The `recent` flag comes from the list, not the URL, so the query's order
// always matches the list's paging.
function documentsQuery(recent: boolean) {
  return async (
    ...[
      client,
      companyId,
      { params, userId, limit, cursor, exactCount, sorts, filters }
    ]: Parameters<ListDefinition["query"]>
  ) => {
    const filter = params.get("q");
    // Without the reader, the list would hold every file shared with them.
    if (filter === "my" && !userId) {
      return {
        data: null,
        error: { message: "My Documents needs the reader's userId" }
      };
    }
    return getDocuments(client, companyId, {
      search: params.get("search"),
      favorite: filter === "starred" ? true : undefined,
      recent: recent ? true : undefined,
      createdBy: filter === "my" ? userId : undefined,
      active: filter !== "trash",
      limit,
      cursor,
      exactCount,
      sorts,
      filters
    });
  };
}

type DocumentRow = NonNullable<
  Awaited<ReturnType<typeof getDocuments>>["data"]
>[number];

/**
 * A signed download token per file-backed row, for the reader. Signing is a
 * server-only HS256 op. Each page mints its own, so every loaded row, and
 * every row of an export, carries one.
 */
async function withDownloadTokens(
  documents: DocumentRow[],
  { companyId, userId }: ListRowsContext
): Promise<Document[]> {
  return Promise.all(
    documents.map(async (document) => ({
      ...document,
      downloadToken:
        document.id && document.path
          ? await generateDownloadToken({
              userId,
              companyId,
              documentId: document.id
            })
          : undefined
    }))
  );
}

const documentExport = {
  rows: withDownloadTokens,
  exportNames: { createdBy: "person" },
  exportValues: {
    labels: (row: Document) => row.labels?.join(", ") ?? null,
    downloadLink: (row: Document) =>
      row.downloadToken
        ? `${ERP_URL}${path.to.download(row.downloadToken)}`
        : ""
  }
} satisfies Partial<ListDefinition<DocumentRow, Document>>;

export const documentsList = {
  key: "documents",
  gate: Permissions.Documents.View,
  ...DOCUMENTS_PAGING,
  query: documentsQuery(false),
  ...documentExport
} satisfies ListDefinition;

/**
 * The "Recent" view has its own default order, so it is its own list: the
 * cursor must follow the order the query uses.
 */
export const recentDocumentsList = {
  key: "recent-documents",
  gate: Permissions.Documents.View,
  ...RECENT_DOCUMENTS_PAGING,
  query: documentsQuery(true),
  ...documentExport
} satisfies ListDefinition;

/** The documents lists. Each entry follows `sales.server.ts`. */
export const documentsLists: Record<string, ListDefinition> = {
  [documentsList.key]: documentsList,
  [recentDocumentsList.key]: recentDocumentsList
};
