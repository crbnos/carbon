// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { activeJobStatuses } from "@carbon/database";
import { getLogger } from "@carbon/logger";
import { RecordOutlet } from "@carbon/react";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Suspense, useMemo } from "react";
import {
  type LoaderFunctionArgs,
  type MetaFunction,
  Await,
  useLoaderData,
  useParams
} from "react-router";
import { PanelProvider, ResizablePanels } from "~/components/Layout/Panels";
import { ExplorerSkeleton } from "~/components/Skeletons";
import { flattenTree } from "~/components/TreeView";
import { getPickingListsForJob } from "~/modules/inventory/inventory.service";
import { getConfigurationParameters } from "~/modules/items/items.utils";
import {
  type getJob,
  getJobCreatedByMrp,
  getJobMaterialsWithQuantityOnHand,
  getJobOrderStatusMap,
  getJobProjectCharge,
  getJobReceiptHolds,
  getJobTrackedEntitiesPreview
} from "~/modules/production/production.service";
import {
  type JobMethodTreeItem,
  getJobMethodTree
} from "~/modules/production/production.utils";
import {
  JobBoMExplorer,
  JobHeader,
  JobProperties
} from "~/modules/production/ui/Jobs";
import type { JobOrderStatusData } from "~/modules/production/ui/Jobs/JobBoMExplorer";
import {
  getFirstArticleInspectionsByJob,
  getFirstArticlesDueForJob
} from "~/modules/quality/quality.service";
import { getLocationTimeZone } from "~/modules/shared/shared.service";
import { getDatabaseClient } from "~/services/database.server";
import { detailBreadcrumb, type Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

// Resolves each job material's procurement status for the BoM explorer badge:
// its quantity-on-hand row (for the "needs ordering" shortfall, matching the
// Materials page) and its purchase order lines (looked up by item + location,
// not jobId, since planning-generated POs aren't linked to the job). Returned as
// a promise so the explorer renders immediately and the badges stream in.
async function getJobOrderStatus(
  client: Parameters<typeof getJob>[0],
  jobId: string,
  companyId: string,
  locationId: string,
  jobStatus: string | null | undefined
): Promise<JobOrderStatusData> {
  const materials = await getJobMaterialsWithQuantityOnHand(
    client,
    jobId,
    companyId,
    locationId
  );

  return getJobOrderStatusMap(
    client,
    jobId,
    companyId,
    locationId,
    jobStatus,
    materials.data ?? [],
    datetime
      .today(await getLocationTimeZone(client, locationId, companyId))
      .toString()
  );
}

export const handle: Handle = {
  appBarSubtitle: msg`Job`,
  breadcrumb: detailBreadcrumb(
    { breadcrumb: msg`Jobs`, to: path.to.jobs },
    (data) => data?.job?.jobId
  ),
  // Everything the job's pages show: an operation finished on the shop floor,
  // a pick, a step record — all reach this page without a reload.
  realtime: [
    { table: "job", column: "id", param: "jobId" },
    { table: "jobOperation", column: "jobId", param: "jobId" },
    { table: "jobMaterial", column: "jobId", param: "jobId" },
    { table: "jobMakeMethod", column: "jobId", param: "jobId" },
    { table: "jobOperationStep", column: "jobId", param: "jobId" },
    { table: "jobOperationStepRecord", column: "jobId", param: "jobId" },
    { table: "productionEvent", column: "jobId", param: "jobId" },
    { table: "pickingListLine", column: "jobId", param: "jobId" },
    {
      // The job's own model. A job without one follows none: attaching a model
      // changes the job row, which is followed above.
      table: "modelUpload",
      filter: ({ data }) =>
        data?.job?.modelUploadId ? `id=eq.${data.job.modelUploadId}` : false
    }
  ]
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.job?.jobId, "Job");

const logger = getLogger("erp", "job");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    { "production.jobs": "View" },
    { bypassRls: true }
  );

  const { jobId } = params;
  if (!jobId) throw new Error("Could not find jobId");

  const [job, tags, projectCharge, createdByMrp, pickingLists] =
    await Promise.all([
      api.production.getJob({ id: jobId }),
      api.shared.getTagsList({ table: "job" }),
      getJobProjectCharge(client, jobId, companyId),
      getJobCreatedByMrp(client, jobId, companyId),
      getPickingListsForJob(client, jobId, companyId)
    ]);

  if (companyId !== job.data?.companyId) {
    throw redirect(path.to.jobs);
  }

  if (pickingLists.error) {
    logger.warning("Could not read the job's picking lists", {
      companyId,
      jobId,
      error: pickingLists.error
    });
  }

  if (job.error) {
    throw redirect(
      path.to.jobs,
      await flash(request, error(job.error, "Failed to load job"))
    );
  }

  // Planner visibility: on a released job, count operations on a batchable
  // process that are in no batch. They run individually (that's the deliberate
  // happy path — never blocked), so this is informational only. The pre-start
  // statuses stand in for the batch builder's production-event exclusion, which
  // PostgREST cannot express in this single query.
  let unbatchedBatchableOperations = 0;
  if (
    (activeJobStatuses as readonly (string | null)[]).includes(job.data.status)
  ) {
    const { count } = await client
      .from("jobOperation")
      .select("id, process!inner(batchable)", { count: "exact", head: true })
      .eq("jobId", jobId)
      .eq("companyId", companyId)
      .eq("process.batchable", true)
      .is("jobOperationBatchId", null)
      .in("status", ["Todo", "Ready", "Waiting"]);
    unbatchedBatchableOperations = count ?? 0;
  }

  // First articles: the job's FAIs, the parts whose FAI is due but not yet
  // created, and the parts another job's open FAI covers (a finished job no
  // longer needs one).
  const [firstArticles, firstArticleNeeds] = await Promise.all([
    getFirstArticleInspectionsByJob(client, jobId, companyId),
    ["Completed", "Cancelled"].includes(job.data.status ?? "")
      ? Promise.resolve({ due: [], coveredElsewhere: [] })
      : getFirstArticlesDueForJob(getDatabaseClient(), client, {
          jobId,
          companyId
        })
  ]);

  return {
    job: job.data,
    firstArticles: firstArticles.data ?? [],
    firstArticlesDue: firstArticleNeeds.due,
    firstArticlesCoveredElsewhere: firstArticleNeeds.coveredElsewhere,
    projectCharge: projectCharge.data ?? null,
    createdByMrp: createdByMrp.data?.createdByMrp ?? false,
    // A failed read only hides the Pick List menu items; it is logged above.
    pickingLists: (pickingLists.data ?? []).map(({ id, pickingListId }) => ({
      id,
      pickingListId
    })),
    receiptHolds:
      job.data.status === "Completed" &&
      !job.data.fixedAssetId &&
      !job.data.fixedAssetClassId &&
      !projectCharge.data?.consumeToProject &&
      job.data.itemTrackingType !== "Non-Inventory" &&
      (job.data.quantityReceivedToInventory ?? 0) < (job.data.quantity ?? 0)
        ? await getJobReceiptHolds(getDatabaseClient(), jobId, companyId)
        : [],
    unbatchedBatchableOperations,
    tags: tags.data ?? [],
    trackedEntities: getJobTrackedEntitiesPreview(client, jobId),
    method: getJobMethodTree(client, jobId), // returns a promise
    orderStatus: getJobOrderStatus(
      client,
      jobId,
      companyId,
      job.data.locationId ?? "",
      job.data.status
    ), // returns a promise
    configurationParameters: getConfigurationParameters(
      client,
      job.data.itemId!,
      companyId
    )
  };
}

export default function JobRoute() {
  const { t } = useLingui();
  const params = useParams();
  const { jobId } = params;
  if (!jobId) throw new Error("Could not find jobId");

  const { method, orderStatus } = useLoaderData<typeof loader>();

  return (
    <PanelProvider>
      <div className="flex flex-col h-[calc(100dvh-var(--topbar-height)-var(--content-inset))] overflow-hidden w-full">
        {/* Keyed by job: a Pause confirmation open on one job must not carry its timers to the next. */}
        <JobHeader key={jobId} />
        <div className="flex h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] overflow-hidden w-full">
          <div className="flex flex-grow overflow-hidden">
            <ResizablePanels
              explorerLabel={t`Structure`}
              explorer={
                <div className="w-full h-full p-2">
                  <Suspense fallback={<ExplorerSkeleton />}>
                    <Await
                      resolve={method}
                      errorElement={
                        <div className="p-2 text-red-500">
                          <Trans>Error loading job tree.</Trans>
                        </div>
                      }
                    >
                      {(resolvedMethod) => (
                        <JobBoMExplorerWrapper
                          method={resolvedMethod.data ?? []}
                          orderStatus={orderStatus}
                        />
                      )}
                    </Await>
                  </Suspense>
                </div>
              }
              content={
                <div className="bg-card h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] overflow-hidden w-full">
                  <RecordOutlet />
                </div>
              }
              properties={<JobProperties key={jobId} />}
            />
          </div>
        </div>
      </div>
    </PanelProvider>
  );
}

function JobBoMExplorerWrapper({
  method,
  orderStatus
}: {
  method: JobMethodTreeItem[] | null;
  orderStatus: Promise<JobOrderStatusData>;
}) {
  const memoizedMethod = useMemo(
    () => (method && method.length > 0 ? flattenTree(method[0]) : []),
    [method]
  );
  return <JobBoMExplorer method={memoizedMethod} orderStatus={orderStatus} />;
}
