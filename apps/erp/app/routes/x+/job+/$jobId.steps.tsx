// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import { useMount, VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { usePanels } from "~/components/Layout";
import {
  getJobOperationStepRecords,
  getStepRecordFiles,
  getStepRecordSerialNumbers,
  JOB_OPERATION_STEP_RECORDS_PAGING
} from "~/modules/production/production.service";
import { JobOperationStepRecordsTable } from "~/modules/production/ui/Jobs";
import { toPage } from "~/utils/cursor";
import { listErrorPage } from "~/utils/list-registry/load.server";
import { path } from "~/utils/path";
import { getGenericQueryFilters } from "~/utils/query";

const logger = getLogger("erp", "job-steps");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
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

  // A page that cannot be read in full is an error, never a partial page: a
  // record shown without its photos reads as "no photos were taken".
  const failed = async (cause: unknown) => {
    if (cursor) {
      logger.error("Failed to load a later page of job step records", {
        companyId,
        error: cause
      });
      return listErrorPage("stepRecords");
    }
    throw redirect(
      path.to.production,
      await flash(
        request,
        error(cause, "Failed to fetch job operation step records")
      )
    );
  };

  const stepRecords = await getJobOperationStepRecords(
    client,
    jobId,
    companyId,
    {
      limit,
      cursor,
      sorts,
      filters,
      search
    }
  );
  if (stepRecords.error) return failed(stepRecords.error);

  const page = toPage(
    stepRecords.data ?? [],
    { limit, sorts },
    JOB_OPERATION_STEP_RECORDS_PAGING
  );

  // An Inspection record's photos live in their own rows: one read for the page.
  const [files, serialNumbers] = await Promise.all([
    getStepRecordFiles(
      client,
      page.rows
        .filter((record) => record.type === "Inspection")
        .map((record) => record.id),
      companyId
    ),
    getStepRecordSerialNumbers(client, page.rows, companyId)
  ]);
  if (files.error) return failed(files.error);
  if (serialNumbers.error) return failed(serialNumbers.error);

  const filesByRecord = Map.groupBy(
    files.data ?? [],
    (file) => file.stepRecordId
  );

  return {
    count: stepRecords.count ?? 0,
    stepRecords: page.rows.map((record) => ({
      ...record,
      serialNumber: serialNumbers.data.get(record.id) ?? null,
      files: filesByRecord.get(record.id) ?? []
    })),
    nextCursor: page.nextCursor
  };
}

export default function JobOperationStepRecordsRoute() {
  const { count, stepRecords, nextCursor } = useLoaderData<typeof loader>();

  const { setIsExplorerCollapsed } = usePanels();

  useMount(() => {
    setIsExplorerCollapsed(true);
  });

  return (
    <VStack
      spacing={0}
      className="h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))]"
    >
      <JobOperationStepRecordsTable
        // @ts-expect-error TS2322
        data={stepRecords}
        count={count}
        nextCursor={nextCursor}
      />
    </VStack>
  );
}
