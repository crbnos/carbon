// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { holdsGate } from "@carbon/database/access";
import { floorRule } from "@carbon/lib/production/floor";
import { loadStartGates } from "@carbon/lib/production/start-gates";
import { getLogger } from "@carbon/logger";
import {
  type LoaderFunctionArgs,
  type MetaFunction,
  useLoaderData,
  useParams
} from "react-router";
import { JobOperation } from "#/components/JobOperation";
import { getCompanySettings } from "#/services/inventory.service";
import {
  getBatchMaterialTotals,
  getBatchWorkInstructions,
  getJob,
  getJobFiles,
  getJobMakeMethod,
  getMethodVersion,
  getJobMaterialsByOperationId,
  getJobMethodBomIdMap,
  getJobOperationBatch,
  getJobOperationById,
  getJobOperationForCompany,
  getJobOperationProcedure,
  getKanbanByJobId,
  getNonConformanceActions,
  getProductionEventsForBatch,
  getProductionEventsForJobOperation,
  getProductionQuantitiesForJobOperation,
  getReworkCorrectionName,
  getThumbnailPathByItemId,
  getTrackedEntitiesForOperation,
  getWorkCenter,
  isFirstOpenOperationOfMakeMethod
} from "#/services/operations.service";
import { getPickingListsForJob } from "#/services/picking.service";
import { getFirstArticlePlansMissingForJob } from "#/services/quality.server";
import { getOpenFirstArticleInspectionsForJob } from "#/services/quality.service";
import type { OperationWithDetails } from "#/services/types";
import { readScreenUnitHolds } from "#/services/unit-hold.server";
import { isFirstOperationOfMakeMethod } from "#/services/work-unit.server";
import { recordMeta } from "#/utils/meta";
import {
  operationUnits,
  isSerialEntityIncompleteForOperation
} from "#/utils/workUnit";

type ExpiredEntityPolicy = "Warn" | "Block" | "BlockWithOverride";

import { redirect } from "@carbon/utils/redirect";
import { makeDurations } from "#/utils/durations";
import { type Handle, startGateRealtime } from "#/utils/handle";
import {
  OUTSIDE_PROCESSING_REFUSAL,
  resolveOperationView
} from "#/utils/operationView";
import { path } from "#/utils/path";
import { isUnitOnHold } from "#/utils/unitHold";

export const handle: Handle = {
  erpLink: ({ data }) =>
    data?.batch?.id
      ? path.to.batchDetail(data.batch.id)
      : data?.job?.id
        ? path.to.jobDetail(data.job.id)
        : undefined,
  realtime: [
    // One operation of one job, unless it runs in a batch: a batch shows its
    // members' steps, materials and timers, which belong to other jobs.
    {
      table: "job",
      filter: ({ data }) =>
        data?.batch || !data?.job?.id ? undefined : `id=eq.${data?.job?.id}`
    },
    {
      // Every operation of the job: the one before this one gates it.
      table: "jobOperation",
      filter: ({ data }) =>
        data?.batch || !data?.job?.id ? undefined : `jobId=eq.${data?.job?.id}`
    },
    {
      table: "jobMaterial",
      filter: ({ data }) =>
        data?.batch || !data?.job?.id ? undefined : `jobId=eq.${data?.job?.id}`
    },
    {
      table: "jobOperationStep",
      filter: ({ data, params }) =>
        data?.batch || !data?.job?.id
          ? undefined
          : `operationId=eq.${params.operationId}`
    },
    {
      table: "jobOperationStepRecord",
      filter: ({ data, params }) =>
        data?.batch || !data?.job?.id
          ? undefined
          : `operationId=eq.${params.operationId}`
    },
    {
      table: "pickingListLine",
      filter: ({ data }) =>
        data?.batch || !data?.job?.id ? undefined : `jobId=eq.${data?.job?.id}`
    },
    {
      // Stock of the job's parts placed in, or taken from, a bin while the
      // operation is open: the Source column shows where it is now.
      table: "itemLedger",
      filter: ({ data }) => {
        const itemIds: string[] = data?.materialItemIds ?? [];
        return itemIds.length ? `itemId=in.(${itemIds.join(",")})` : false;
      }
    },
    {
      // A replacement the water spider brings clears the material's marker.
      table: "materialRequest",
      filter: ({ data, params }) =>
        data?.batch || !data?.job?.id
          ? undefined
          : `jobOperationId=eq.${params.operationId}`
    },
    ...startGateRealtime
  ]
};

const logger = getLogger("mes", "operation");

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(
    [
      data?.batch?.readableId ?? data?.operation?.jobReadableId,
      data?.operation?.description
    ],
    "Operation"
  );

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { userId, companyId, permissions } = await authorize(request, {});

  const { operationId } = params;
  if (!operationId) throw new Error("Operation ID is required");

  const url = new URL(request.url);
  const trackedEntityId = url.searchParams.get("trackedEntityId");

  const serviceRole = await getCarbonServiceRole();

  // Every read below is service-role, so verify the caller-supplied ids belong
  // to this company first (the tracked entity feeds the genealogy lookup).
  const [ownedOperation, ownedEntity] = await Promise.all([
    getJobOperationForCompany(serviceRole, operationId, companyId),
    trackedEntityId
      ? serviceRole
          .from("trackedEntity")
          .select("id")
          .eq("id", trackedEntityId)
          .eq("companyId", companyId)
          .maybeSingle()
      : null
  ]);
  if (!ownedOperation.data || (ownedEntity && !ownedEntity.data)) {
    logger.warning("Operation or tracked entity not found in company", {
      companyId,
      operationId,
      trackedEntityId,
      error: ownedOperation.error ?? ownedEntity?.error
    });
    throw redirect(
      path.to.operations,
      await flash(
        request,
        error(
          ownedOperation.error ?? ownedEntity?.error ?? null,
          "Operation not found"
        )
      )
    );
  }

  // One wave: everything below needs only ids the ownership check returned, so
  // it is read before the redirect checks rather than one step after another.
  // A redirect discards reads the page then never uses; the ids are the
  // company's, so nothing leaks.
  const {
    jobId,
    jobMakeMethodId,
    jobOperationBatchId: batchId,
    operationType
  } = ownedOperation.data;

  // Redirect guard (ADR-0005): each view has its own route. Guards only
  // redirect kinds they don't serve, so no loop. Checked before the read wave,
  // which the other route runs itself.
  if (resolveOperationView(operationType) === "assembly") {
    throw redirect(path.to.assembly(operationId) + url.search);
  }
  if (resolveOperationView(operationType) === "inspection") {
    throw redirect(path.to.inspection(operationId) + url.search);
  }

  const operationPromise = getJobOperationById(serviceRole, operationId);
  const unitsPromise = jobMakeMethodId
    ? getTrackedEntitiesForOperation(serviceRole, {
        jobId,
        includeSerialOutputs:
          ownedOperation.data.jobMakeMethod?.requiresSerialTracking === true,
        operationId,
        jobMakeMethodId,
        companyId
      })
    : null;
  const makeMethodPromise = jobMakeMethodId
    ? getJobMakeMethod(serviceRole, jobMakeMethodId)
    : null;
  // The batch's events and material totals are used only once it is released.
  const batchPromise = batchId
    ? getJobOperationBatch(serviceRole, batchId, companyId)
    : null;
  const releasedBatchId = batchPromise?.then((result) =>
    result.data?.status === "Active" || result.data?.status === "Completing"
      ? batchId
      : null
  );
  const opEventsPromise = getProductionEventsForJobOperation(serviceRole, {
    operationId,
    userId
  });
  const batchEventsPromise =
    releasedBatchId?.then((id) =>
      id ? getProductionEventsForBatch(serviceRole, id) : null
    ) ?? null;
  const companySettingsPromise = getCompanySettings(serviceRole, companyId);
  // One read for the work center's name, the Maintenance button and Start.
  const workCenterPromise = operationPromise.then((result) => {
    const workCenterId = result.data?.[0]?.workCenterId;
    return workCenterId
      ? getWorkCenter(serviceRole, workCenterId, companyId)
      : null;
  });
  const [
    opEvents,
    quantities,
    job,
    operation,
    batchResult,
    batchEvents,
    batchMaterialTotals,
    thumbnailPath,
    correctionName,
    trackedEntities,
    jobMakeMethod,
    methodVersion,
    kanban,
    bomIdMap,
    companySettings,
    isFirstOperation,
    openFirstArticles,
    firstArticlePlansMissingForJob,
    isFirstOpenOperation,
    materialItems,
    unitHolds,
    workCenterRead,
    pickingLists,
    startGates
  ] = await Promise.all([
    opEventsPromise,
    getProductionQuantitiesForJobOperation(serviceRole, operationId),
    getJob(serviceRole, jobId),
    operationPromise,
    batchPromise,
    batchEventsPromise,
    releasedBatchId?.then((id) =>
      id
        ? getBatchMaterialTotals(serviceRole, { batchId: id, companyId })
        : null
    ) ?? null,
    operationPromise.then((result) => {
      const itemId = result.data?.[0]?.itemId;
      return itemId ? getThumbnailPathByItemId(serviceRole, itemId) : null;
    }),
    operationPromise.then((result) =>
      getReworkCorrectionName(
        serviceRole,
        result.data?.[0]?.reworkId,
        companyId
      )
    ),
    unitsPromise,
    makeMethodPromise,
    makeMethodPromise?.then((result) =>
      getMethodVersion(serviceRole, result.data, companyId)
    ) ?? null,
    getKanbanByJobId(serviceRole, jobId),
    getJobMethodBomIdMap(serviceRole, jobId),
    companySettingsPromise,
    jobMakeMethodId
      ? isFirstOperationOfMakeMethod(serviceRole, { companyId, operationId })
      : false,
    getOpenFirstArticleInspectionsForJob(serviceRole, jobId, companyId),
    getFirstArticlePlansMissingForJob(serviceRole, { jobId, companyId }),
    jobMakeMethodId
      ? isFirstOpenOperationOfMakeMethod(
          serviceRole,
          companyId,
          operationId,
          jobMakeMethodId
        )
      : false,
    // Only the ids: the realtime filter above needs them before the deferred
    // materials read resolves.
    serviceRole
      .from("jobMaterial")
      .select("itemId")
      .eq("jobId", jobId)
      .eq("companyId", companyId),
    // The units on hold for an open quality issue. Chained on the units and
    // make method reads, so it stays in this wave.
    Promise.all([unitsPromise, makeMethodPromise]).then(([units, makeMethod]) =>
      readScreenUnitHolds(serviceRole, {
        companyId,
        operationId,
        serial: !!makeMethod?.data?.requiresSerialTracking,
        unitIds: (units?.data ?? []).map((unit) => unit.id)
      })
    ),
    workCenterPromise,
    // The lists the Pick List menu item opens. A failed read only hides it.
    getPickingListsForJob(serviceRole, { jobId, companyId }),
    // A failed read fails open; the timer Start re-checks on its own read.
    Promise.all([
      operationPromise,
      opEventsPromise,
      batchEventsPromise,
      companySettingsPromise,
      workCenterPromise
    ]).then(([operation, events, batchEvents, settings, workCenter]) => {
      const row = operation.data?.[0];
      return loadStartGates(serviceRole, {
        companyId,
        employeeId: userId,
        operation: {
          id: operationId,
          status: row?.operationStatus ?? null,
          workCenterId: row?.workCenterId ?? null,
          jobOperationBatchId: batchId ?? null
        },
        jobStatus: row?.jobStatus ?? null,
        hasTime: !!events.error || (events.data ?? []).length > 0,
        batchHasTime: batchEvents
          ? !!batchEvents.error || (batchEvents.data ?? []).length > 0
          : undefined,
        settings: settings.data,
        workCenter: workCenter?.data ?? null,
        permitted: (gate) => holdsGate(permissions, gate, companyId)
      });
    })
  ]);
  // A failed read is not blocked, as the timer Start's own read (`maintenanceBlock`).
  if (workCenterRead?.error) {
    logger.warning("Could not read the operation's work center", {
      companyId,
      operationId,
      error: workCenterRead.error
    });
  }
  if (pickingLists.error) {
    logger.warning("Could not read the job's picking lists", {
      companyId,
      jobId,
      error: pickingLists.error
    });
  }
  const workCenterRow = workCenterRead?.data;
  const workCenter =
    workCenterRow?.id && workCenterRow.name
      ? { ...workCenterRow, id: workCenterRow.id, name: workCenterRow.name }
      : null;

  if (job.error) {
    throw redirect(
      path.to.operations,
      await flash(request, error(job.error, "Failed to fetch job"))
    );
  }

  if (operation.error) {
    throw redirect(
      path.to.operations,
      await flash(request, error(operation.error, "Failed to fetch operation"))
    );
  }

  if (!job.data.itemId) {
    throw redirect(
      path.to.operations,
      await flash(request, error("Item ID is required", "Failed to fetch item"))
    );
  }

  const op = operation.data?.[0];
  if (!op) {
    logger.warning("Operation not found after the ownership check", {
      companyId,
      operationId
    });
    throw redirect(
      path.to.operations,
      await flash(request, error(null, "Operation not found"))
    );
  }

  // The type the early redirect used came from the ownership read; check the
  // row this page renders too.
  if (resolveOperationView(op.operationType) === "assembly") {
    throw redirect(path.to.assembly(operationId) + url.search);
  }
  if (resolveOperationView(op.operationType) === "inspection") {
    throw redirect(path.to.inspection(operationId) + url.search);
  }

  // Subcontracted work runs at the supplier, never on the shop floor. The
  // boards hide it; this refuses a job-view or direct link too.
  if (op.operationType === "Outside Processing") {
    throw redirect(
      path.to.operations,
      await flash(request, error(null, OUTSIDE_PROCESSING_REFUSAL))
    );
  }

  // Batch membership (from the ownership check: get_job_operation_by_id omits
  // jobOperationBatchId). When the op belongs to a batch that is still
  // Active/Completing, the operation view runs in batch mode: it shows the
  // shared batch timer and completes the whole batch. A Completed batch was
  // already re-sliced per member — it renders as a plain operation view.
  let batch: Awaited<ReturnType<typeof getJobOperationBatch>>["data"] | null =
    null;
  let events = opEvents;
  // An unread batch cannot prove it was released: refuse rather than skip
  // the floor rule below. A partial read (members or planned lots missing)
  // refuses too: the completion form must not run on lots it could not read.
  if (batchResult && (!batchResult.data || batchResult.error)) {
    throw redirect(
      path.to.operations,
      await flash(
        request,
        error(batchResult.error, "Failed to load the operation's batch", {
          operationId,
          batchId
        })
      )
    );
  }
  // The floor rule the timer Start runs, on the statuses read above.
  const notOnFloor = floorRule({
    jobOperationBatchId: batchId,
    batchStatus: batchResult?.data?.status,
    jobStatus: job.data.status
  });
  if (notOnFloor) {
    throw redirect(
      path.to.operations,
      await flash(request, error(null, notOnFloor))
    );
  }
  if (
    batchResult?.data &&
    (batchResult.data.status === "Active" ||
      batchResult.data.status === "Completing")
  ) {
    batch = batchResult.data;
    // The batch's events (all members' timers) instead of this op's.
    if (batchEvents) events = batchEvents;
  }

  // The make method's open First Article lot, if any: every operation of the
  // method shows the "First article required" banner until it is decided.
  const firstArticles = (openFirstArticles.data ?? [])
    .filter((lot) => lot.sourceDocumentLineId === op.jobMakeMethodId)
    .map((lot) => ({
      id: lot.id,
      inspectionId: lot.inspectionId,
      itemReadableId: lot.item?.readableId ?? lot.itemReadableId ?? null
    }));
  // A part of this make method that needs a first article but has no plan to
  // inspect against — the ERP release blocker, which an MES auto-start skips.
  const firstArticlePlansMissing = firstArticlePlansMissingForJob
    .filter((need) => need.jobMakeMethodId === op.jobMakeMethodId)
    .map((need) => need.description);

  const inventoryShelfLife = (companySettings.data?.inventoryShelfLife ??
    null) as { expiredEntityPolicy?: ExpiredEntityPolicy } | null;
  const expiredEntityPolicy: ExpiredEntityPolicy =
    inventoryShelfLife?.expiredEntityPolicy ?? "Block";
  const autoSelectMaterialWithoutPickingList =
    companySettings.data?.autoSelectMaterialWithoutPickingList ?? false;
  const requireTrackedMaterialsIssued =
    companySettings.data?.requireTrackedMaterialsIssued ?? false;

  // Is this the first operation in the routing? A serial unit only earns a
  // printed label when it is completed at its first operation, so:
  //  - first operation: no labels exist yet → the operator flows unit-by-unit
  //    (auto-select here on arrival, and in the client after each completion);
  //  - later operations: every unit already has a label → the operator
  //    scans/selects each unit (no auto-select, here or in the client).
  //    (isFirstOperation is read in the first wave above.)

  // On the first operation only, auto-select the first incomplete unit when none
  // is in the URL. Later operations leave it unset so the client presents the
  // scan/select picker for every unit (including the first one picked up).
  if (
    !trackedEntityId &&
    isFirstOperation &&
    trackedEntities?.data &&
    trackedEntities?.data.length > 0
  ) {
    // A unit on hold for an open quality issue is not the next unit.
    const nextTrackedEntity = operationUnits(
      trackedEntities.data,
      op.operationQuantity,
      jobMakeMethod?.data?.requiresSerialTracking
        ? { operationId, holds: unitHolds }
        : undefined
    ).find(
      (entity) =>
        isSerialEntityIncompleteForOperation(entity, operationId) &&
        !isUnitOnHold(unitHolds, entity.id)
    );
    if (nextTrackedEntity) {
      const redirectUrl = new URL(request.url);
      redirectUrl.searchParams.set("trackedEntityId", nextTrackedEntity.id);
      throw redirect(`${redirectUrl.pathname}${redirectUrl.search}`);
    }
  }

  return {
    batch,
    bomIdMap: Object.fromEntries(bomIdMap),
    events: events.data ?? [],
    quantities: (quantities.data ?? []).reduce(
      (acc, curr) => {
        if (curr.type === "Scrap") {
          acc.scrap += curr.quantity;
        } else if (curr.type === "Production") {
          acc.production += curr.quantity;
        } else if (curr.type === "Rework") {
          acc.rework += curr.quantity;
        }
        return acc;
      },
      { scrap: 0, production: 0, rework: 0 }
    ),
    job: job.data,
    materialItemIds: [
      ...new Set((materialItems.data ?? []).map((row) => row.itemId))
    ],
    jobMakeMethod: jobMakeMethod?.data ?? null,
    methodVersion,
    kanban: kanban.data,
    pickingLists: (pickingLists.data ?? []).map(({ id, pickingListId }) => ({
      id,
      pickingListId
    })),
    files: getJobFiles(serviceRole, companyId, job.data, operation.data),
    // Batch mode: the combined per-item requirement across every member, so
    // the materials panel can show the one shared pick.
    batchMaterialTotals: batch ? batchMaterialTotals : null,
    // Batch mode: steps, parameters and files across every member (deferred).
    batchWorkInstructions: batch
      ? getBatchWorkInstructions(serviceRole, {
          batchId: batch.id as string,
          companyId
        })
      : null,
    materials: getJobMaterialsByOperationId(serviceRole, {
      operation: operation.data?.[0],
      // A serial part shows a unit's inputs only for the unit in the URL; a
      // batch part shows its lot's.
      trackedEntityId:
        trackedEntityId ??
        (jobMakeMethod?.data?.requiresSerialTracking
          ? undefined
          : trackedEntities?.data?.find(
              (entity) =>
                entity.status !== "Consumed" && entity.status !== "Scrapped"
            )?.id),
      requiresSerialTracking:
        jobMakeMethod?.data?.requiresSerialTracking ?? false
    }),
    trackedEntities: trackedEntities?.data ?? [],
    unitHolds,
    isFirstOperation,
    isFirstOpenOperation,
    requireTrackedMaterialsIssued,
    nonConformanceActions: getNonConformanceActions(serviceRole, {
      itemId: operation.data?.[0].itemId,
      processId: operation.data?.[0].processId,
      companyId
    }),
    operation: makeDurations(operation.data?.[0]) as OperationWithDetails,
    gates: startGates.gates,
    oneJobAtATime: startGates.oneJobAtATime,
    expiredEntityPolicy,
    autoSelectMaterialWithoutPickingList,
    firstArticles,
    firstArticlePlansMissing,
    procedure: getJobOperationProcedure(serviceRole, operation.data?.[0].id),
    workCenter,
    thumbnailPath,
    correctionName
  };
}

export default function OperationRoute() {
  const { operationId } = useParams();
  if (!operationId) throw new Error("Operation ID is required");

  const {
    gates,
    batch,
    batchMaterialTotals,
    batchWorkInstructions,
    events,
    expiredEntityPolicy,
    autoSelectMaterialWithoutPickingList,
    files,
    firstArticles,
    firstArticlePlansMissing,
    job,
    jobMakeMethod,
    methodVersion,
    kanban,
    materials,
    operation,
    pickingLists,
    procedure,
    thumbnailPath,
    correctionName,
    trackedEntities,
    unitHolds,
    isFirstOperation,
    isFirstOpenOperation,
    requireTrackedMaterialsIssued,
    workCenter,
    nonConformanceActions
  } = useLoaderData<typeof loader>();

  return (
    <JobOperation
      key={`job-operation-${operationId}`}
      gates={gates}
      batch={batch}
      batchMaterialTotals={batchMaterialTotals}
      batchWorkInstructions={batchWorkInstructions}
      events={events}
      expiredEntityPolicy={expiredEntityPolicy}
      autoSelectMaterialWithoutPickingList={
        autoSelectMaterialWithoutPickingList
      }
      files={files}
      firstArticles={firstArticles}
      firstArticlePlansMissing={firstArticlePlansMissing}
      kanban={kanban}
      pickingLists={pickingLists}
      materials={materials}
      method={jobMakeMethod}
      methodVersion={methodVersion}
      trackedEntities={trackedEntities}
      unitHolds={unitHolds}
      isFirstOperation={isFirstOperation}
      isFirstOpenOperation={isFirstOpenOperation}
      requireTrackedMaterialsIssued={requireTrackedMaterialsIssued}
      nonConformanceActions={nonConformanceActions}
      operation={operation}
      procedure={procedure}
      job={job}
      thumbnailPath={thumbnailPath}
      correctionName={correctionName}
      workCenter={workCenter}
    />
  );
}
