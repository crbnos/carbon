// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A job's partial ID tags, newest first: read-only, as the MES makes and
// voids them.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import { RecordOutlet, useMount, VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { usePanels } from "~/components/Layout";
import { PARTIAL_ID_TAGS_PAGING } from "~/modules/production/production.service";
import { PartialIdTagsTable } from "~/modules/production/ui/Jobs";
import { toPage } from "~/utils/cursor";
import type { Handle } from "~/utils/handle";
import { listErrorPage } from "~/utils/list-registry/load.server";
import { path, requestReferrer } from "~/utils/path";
import { getGenericQueryFilters } from "~/utils/query";

/** A tag made, voided or printed in the MES reaches the open tab. */
export const handle: Handle = {
  realtime: [
    { table: "partialIdTag", column: "jobId", param: "jobId" },
    // A print names its tag, not the job (no ancestor hop to it): follow the
    // company's prints, which reloads only the pages this tab has loaded.
    "partialIdTagPrint"
  ]
};

const logger = getLogger("erp", "job-partial-id-tags");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { companyId, api } = await authorize(
    request,
    Permissions.Production.Jobs.View
  );

  const { jobId } = params;
  if (!jobId) throw new Error("Could not find jobId");

  const url = new URL(request.url);
  const searchParams = new URLSearchParams(url.search);
  const search = searchParams.get("search");
  const { limit, cursor, sorts, filters } =
    getGenericQueryFilters(searchParams);

  // A later page (`?after=`) is read for its rows only: skip the operations
  // the Operation filter lists.
  const [result, operations] = await Promise.all([
    api.production.getJobPartialIdTags({
      jobId,
      search,
      limit,
      cursor,
      sorts,
      filters
    }),
    cursor ? null : api.production.getJobOperationsList({ jobId })
  ]);

  if (operations?.error) {
    throw redirect(
      requestReferrer(request) ?? path.to.job(jobId),
      await flash(
        request,
        error(operations.error, "Failed to fetch job operations")
      )
    );
  }

  if (result.error) {
    if (cursor) {
      logger.error("Failed to load a later page of partial ID tags", {
        companyId,
        error: result.error
      });
      return listErrorPage("tags");
    }
    throw redirect(
      requestReferrer(request) ?? path.to.job(jobId),
      await flash(
        request,
        error(result.error, "Failed to fetch partial ID tags")
      )
    );
  }

  const page = toPage(
    result.data.rows ?? [],
    { limit, sorts },
    PARTIAL_ID_TAGS_PAGING
  );

  return {
    count: result.data.count ?? 0,
    tags: page.rows,
    nextCursor: page.nextCursor,
    operations: operations?.data ?? []
  };
}

export default function PartialIdTagsRoute() {
  const { count, tags, nextCursor, operations } =
    useLoaderData<typeof loader>();

  const { setIsExplorerCollapsed } = usePanels();

  useMount(() => {
    setIsExplorerCollapsed(true);
  });

  return (
    <>
      <VStack
        spacing={0}
        className="h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))]"
      >
        <PartialIdTagsTable
          data={tags}
          count={count}
          nextCursor={nextCursor}
          operations={operations}
        />
      </VStack>
      <RecordOutlet />
    </>
  );
}
