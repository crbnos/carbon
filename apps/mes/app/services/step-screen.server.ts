// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { holdsGate } from "@carbon/database/access";
import { round } from "@carbon/database/precision";
import { floorRuleRefusal } from "@carbon/lib/production/floor";
import { getLogger } from "@carbon/logger";
import { redirect } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import { getCompanySettings } from "#/services/inventory.service";
import {
  countAuthoredSteps,
  getAbilityShortfall,
  getAssemblyPlaybackByOperationId,
  getJob,
  getJobFiles,
  getJobMakeMethod,
  getMethodVersion,
  getJobMaterialsByOperationId,
  getJobOperationById,
  getJobOperationForCompany,
  getJobOperationProcedure,
  getKanbanByJobId,
  getModelUploadsByIds,
  getNcrsByJobOperationId,
  getNonConformanceActions,
  getProductionEventsForJobOperation,
  getProductionQuantitiesForJobOperation,
  getReworkCorrectionName,
  getThumbnailPathByItemId,
  getToolsByOperationId,
  getTrackedEntitiesForOperation,
  getWorkCenter,
  isFirstOpenOperationOfMakeMethod
} from "#/services/operations.service";
import { getPickingListsForJob } from "#/services/picking.service";
import type { OperationWithDetails } from "#/services/types";
import { readScreenUnitHolds } from "#/services/unit-hold.server";
import { isFirstOperationOfMakeMethod } from "#/services/work-unit.server";
import { makeDurations } from "#/utils/durations";
import {
  operationViewFacts,
  resolveOperationView
} from "#/utils/operationView";
import { path } from "#/utils/path";
import { operationUnits } from "#/utils/workUnit";

type ExpiredEntityPolicy = "Warn" | "Block" | "BlockWithOverride";

const logger = getLogger("mes", "step-screen");

/**
 * The loader of the step-by-step screen (`AssemblyView`). The assembly route
 * serves Assembly operations with it, and the guided route serves Process
 * operations that have steps. Each route passes the view it serves; an
 * operation of another view goes back to the operation route.
 *
 * @throws a redirect when the operation is not the company's, is not on the
 * floor, or belongs to another view.
 */
export async function loadStepScreen(
  { request, params }: LoaderFunctionArgs,
  view: "assembly" | "guided"
) {
  const { userId, companyId, permissions } = await authorize(request);

  // Manager-only "complete all steps" override is gated on Jobs at Full:
  // operators hold Edit (they record steps) but not Full, so it cleanly
  // separates managers from operators regardless of how a company names its employee types.
  // On a console it is the pinned operator's grants (`authorize`).
  const { operationId } = params;
  if (!operationId) throw new Error("Operation ID is required");

  const url = new URL(request.url);
  const trackedEntityId = url.searchParams.get("trackedEntityId");

  const serviceRole = await getCarbonServiceRole();

  // Every read below is service-role: verify the operation is this company's.
  const [ownedOperation, authoredSteps] = await Promise.all([
    getJobOperationForCompany(serviceRole, operationId, companyId),
    countAuthoredSteps(serviceRole, operationId, companyId)
  ]);
  const canOverrideComplete = holdsGate(
    permissions,
    { "production.jobs": "Full" },
    companyId
  );
  if (!ownedOperation.data) {
    logger.warning("Operation not found in company", {
      companyId,
      operationId,
      error: ownedOperation.error
    });
    throw redirect(
      path.to.operations,
      await flash(request, error(ownedOperation.error, "Operation not found"))
    );
  }

  // One wave: everything below needs only ids the ownership check returned (or
  // chains on the operation / procedure read), so it is read before the
  // redirect checks rather than one step after another. A redirect discards
  // reads the page then never uses; the ids are the company's.
  const {
    jobId,
    jobMakeMethodId,
    jobOperationBatchId,
    jobOperationBatch: ownedBatch,
    operationType
  } = ownedOperation.data;
  if (authoredSteps.error) {
    // With no count a Process operation goes back to the operation route,
    // which shows every step.
    logger.error("Failed to count the operation's steps", {
      companyId,
      operationId,
      error: authoredSteps.error
    });
  }
  const viewFacts = operationViewFacts({
    batchId: jobOperationBatchId,
    batchStatus: ownedBatch?.status ?? null,
    authoredStepCount: authoredSteps.count ?? 0
  });

  // Redirect guard (ADR-0005): only the operations of this view render here.
  // Anything else goes back to the operation route (which renders its own view,
  // or redirects again). Guards only redirect kinds they don't serve, so no
  // loop. Checked before the read wave.
  if (resolveOperationView(operationType, viewFacts) !== view) {
    throw redirect(path.to.operation(operationId) + url.search);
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
  const procedurePromise = getJobOperationProcedure(serviceRole, operationId);
  const [
    job,
    operation,
    thumbnailPath,
    correctionName,
    trackedEntities,
    jobMakeMethod,
    methodVersion,
    procedure,
    tools,
    ncrs,
    events,
    nonConformanceActions,
    assemblyPlayback,
    quantities,
    workCenter,
    kanban,
    slideModelUploads,
    companySettings,
    abilityWarning,
    openEvent,
    isFirstOperation,
    isFirstOpenOperation,
    unitHolds,
    pickingLists
  ] = await Promise.all([
    getJob(serviceRole, jobId),
    operationPromise,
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
    procedurePromise,
    getToolsByOperationId(serviceRole, operationId),
    getNcrsByJobOperationId(serviceRole, operationId),
    getProductionEventsForJobOperation(serviceRole, { operationId, userId }),
    // A missing operation row redirects below, so these chains skip it.
    operationPromise.then((result) => {
      const row = result.data?.[0];
      return row
        ? getNonConformanceActions(serviceRole, {
            itemId: row.itemId,
            processId: row.processId,
            companyId
          })
        : [];
    }),
    getAssemblyPlaybackByOperationId(serviceRole, operationId),
    getProductionQuantitiesForJobOperation(serviceRole, operationId),
    operationPromise.then((result) => {
      const row = result.data?.[0];
      return row
        ? getWorkCenter(serviceRole, row.workCenterId, companyId)
        : null;
    }),
    getKanbanByJobId(serviceRole, jobId),
    // 3D model slides reference modelUpload rows; resolve their render
    // metadata (glbPath / modelPath / thumbnail) in one query.
    procedurePromise.then((procedure) => {
      const slideModelIds = Array.from(
        new Set(
          procedure.attributes.flatMap((step) =>
            (step.jobOperationStepSlide ?? []).map(
              (slide) => slide.modelUploadId
            )
          )
        )
      ).filter((id): id is string => !!id);
      return slideModelIds.length > 0
        ? getModelUploadsByIds(serviceRole, slideModelIds)
        : null;
    }),
    // Expiry policy for the issue-material modal — same source as the operation view.
    getCompanySettings(serviceRole, companyId),
    getAbilityShortfall(serviceRole, {
      operationId,
      employeeId: userId,
      companyId
    }),
    // Open Labor production event for this operator+operation drives the timer.
    serviceRole
      .from("productionEvent")
      .select("id, startTime")
      .eq("jobOperationId", operationId)
      .eq("employeeId", userId)
      .eq("type", "Labor")
      .is("endTime", null)
      .order("startTime", { ascending: false })
      .limit(1)
      .maybeSingle(),
    // Is this the first operation in the routing? A serial unit only earns a printed
    // label when completed at its first operation, so the first op flows unit-by-unit
    // (auto-select), and later ops scan/select (labels exist).
    jobMakeMethodId
      ? isFirstOperationOfMakeMethod(serviceRole, { companyId, operationId })
      : false,
    jobMakeMethodId
      ? isFirstOpenOperationOfMakeMethod(
          serviceRole,
          companyId,
          operationId,
          jobMakeMethodId
        )
      : false,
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
    // The lists the Pick List menu item opens. A failed read only hides it.
    getPickingListsForJob(serviceRole, { jobId, companyId })
  ]);

  if (job.error)
    throw redirect(
      path.to.operations,
      await flash(request, error(job.error, "Failed to fetch job"))
    );
  if (operation.error)
    throw redirect(
      path.to.operations,
      await flash(request, error(operation.error, "Failed to fetch operation"))
    );
  if (pickingLists.error) {
    // The More sheet then shows no pick lists; the screen still opens.
    logger.warning("Could not read the job's picking lists", {
      companyId,
      jobId,
      error: pickingLists.error
    });
  }

  const notOnFloor = await floorRuleRefusal(serviceRole, {
    jobId,
    jobStatus: job.data?.status ?? null,
    jobOperationBatchId,
    companyId
  });
  if (notOnFloor) {
    throw redirect(
      path.to.operations,
      await flash(request, error(null, notOnFloor))
    );
  }

  const op = operation.data?.[0];
  if (!op) throw redirect(path.to.operations);
  // The early redirect used the ownership read's type; check the row this
  // page renders too.
  if (resolveOperationView(op.operationType, viewFacts) !== view) {
    throw redirect(path.to.operation(operationId) + url.search);
  }

  const productionQuantities = (quantities.data ?? []).reduce(
    (acc, curr) => {
      if (curr.type === "Scrap") acc.scrap += curr.quantity;
      else if (curr.type === "Production") acc.production += curr.quantity;
      else if (curr.type === "Rework") acc.rework += curr.quantity;
      return acc;
    },
    { scrap: 0, production: 0, rework: 0 }
  );

  const inventoryShelfLife = (companySettings.data?.inventoryShelfLife ??
    null) as { expiredEntityPolicy?: ExpiredEntityPolicy } | null;
  const expiredEntityPolicy: ExpiredEntityPolicy =
    inventoryShelfLife?.expiredEntityPolicy ?? "Block";

  // Passive operation timer (opt-in). When on, the assembly view auto-starts the operator's
  // timer on open (see AutoTimer in AssemblyView). It never auto-ends a timer.
  const autoStartOperationTimer =
    companySettings.data?.autoStartOperationTimer ?? false;
  const requireTrackedMaterialsIssued =
    companySettings.data?.requireTrackedMaterialsIssued ?? false;
  // A Process operation issues as the operation view does (see AssemblyView).
  const autoSelectMaterialWithoutPickingList =
    companySettings.data?.autoSelectMaterialWithoutPickingList ?? false;

  // Resolve the unit the materials/consume target key off. Only serial/batch parents
  // bind per-unit tracked entities; inventory/non-inventory parents page purely by index,
  // so their stray inventory entities must NOT seed the unit axis. Navigable units are
  // capped to the operation quantity (a job can pre-generate extra serials). An explicit
  // ?trackedEntityId wins; otherwise honor the ?unit index, so client navigation to an
  // untracked unit isn't snapped back to unit 0.
  const allEntities = trackedEntities?.data ?? [];
  const opQty = Math.max(
    1,
    round((op.operationQuantity as number) ?? allEntities.length, 0)
  );
  const isParentTracked =
    (jobMakeMethod?.data?.requiresSerialTracking ?? false) ||
    (jobMakeMethod?.data?.requiresBatchTracking ?? false);
  // A rework or correction copy works only the units sent into it, so the
  // navigable units are those; each keeps its place in the full axis, which
  // keys its step records and issue stamps (AssemblyView does the same).
  const navEntities = isParentTracked
    ? operationUnits(
        allEntities,
        opQty,
        jobMakeMethod?.data?.requiresSerialTracking
          ? { operationId, holds: unitHolds }
          : undefined
      )
    : [];
  const unitParam = Number.parseInt(url.searchParams.get("unit") ?? "", 10);
  const entityIndex = trackedEntityId
    ? navEntities.findIndex((te) => te.id === trackedEntityId)
    : -1;
  // Must match AssemblyView.currentUnitIndex: with no explicit ?unit/?trackedEntityId,
  // land on the NEXT unit still to build (quantityComplete), not unit 0 — for EVERY
  // tracking type. A serial parent seeds trackedEntityId to this unit's entity below,
  // so a fresh load resumes on the in-progress unit instead of a finished unit 1. The
  // component deletes ?unit after completing a unit and rolls forward on quantityComplete;
  // material issue attribution also keys off this unit, so a stale 0 would mis-credit it.
  const quantityComplete = Math.max(
    0,
    round((op.quantityComplete as number) ?? 0, 0)
  );
  const defaultUnitIndex = Math.min(quantityComplete, Math.max(0, opQty - 1));
  const unitIndex =
    entityIndex >= 0
      ? entityIndex
      : Number.isInteger(unitParam) && unitParam >= 0 && unitParam < opQty
        ? unitParam
        : defaultUnitIndex;
  // A batch parent shares ONE lot across every unit, so its lot entity binds to all
  // units regardless of the unit index; a serial parent binds a distinct entity per
  // unit (navEntities[unitIndex]).
  const effectiveEntityId =
    (jobMakeMethod?.data?.requiresBatchTracking ?? false)
      ? navEntities[0]?.id
      : navEntities[unitIndex]?.id;

  const materials = await getJobMaterialsByOperationId(serviceRole, {
    operation: op,
    trackedEntityId: effectiveEntityId,
    requiresSerialTracking:
      jobMakeMethod?.data?.requiresSerialTracking ?? false,
    requiresBatchTracking: jobMakeMethod?.data?.requiresBatchTracking ?? false,
    unitIndex: navEntities[unitIndex]
      ? allEntities.indexOf(navEntities[unitIndex])
      : unitIndex
  });

  return {
    abilityWarning,
    job: job.data,
    operation: makeDurations(op) as OperationWithDetails,
    thumbnailPath,
    correctionName,
    trackedEntities: trackedEntities?.data ?? [],
    unitHolds,
    // The resolved entity for the current unit, or null for untracked units, so the
    // component falls back to the ?unit index instead of snapping back to unit 0.
    trackedEntityId: effectiveEntityId ?? null,
    materials,
    procedure,
    tools: tools.data ?? [],
    ncrs: ncrs.data ?? [],
    methodVersion,
    requiresSerialTracking:
      jobMakeMethod?.data?.requiresSerialTracking ?? false,
    requiresBatchTracking: jobMakeMethod?.data?.requiresBatchTracking ?? false,
    isFirstOperation,
    isFirstOpenOperation,
    requireTrackedMaterialsIssued,
    autoSelectMaterialWithoutPickingList,
    openEvent: openEvent.data ?? null,
    events: events.data ?? [],
    nonConformanceActions,
    expiredEntityPolicy,
    autoStartOperationTimer,
    productionQuantities,
    workCenter:
      (workCenter?.data as {
        id: string;
        name: string;
        isBlocked: boolean | null;
        blockingDispatchId: string | null;
        blockingDispatchReadableId: string | null;
      } | null) ?? null,
    kanban: kanban.data ?? null,
    jobId: job.data.id ?? null,
    canOverrideComplete,
    modelPath:
      (op as { itemModelPath?: string | null }).itemModelPath ??
      (job.data as { modelPath?: string | null }).modelPath ??
      null,
    slideModels: Object.fromEntries(
      (slideModelUploads?.data ?? []).map((model) => [model.id, model])
    ),
    assemblyPlayback,
    pickingLists: (pickingLists.data ?? []).map(({ id, pickingListId }) => ({
      id,
      pickingListId
    })),
    // Streamed: the Files tab waits for it, the steps do not.
    files: getJobFiles(serviceRole, companyId, job.data, operation.data)
  };
}
