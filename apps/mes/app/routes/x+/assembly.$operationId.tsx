// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { holdsGate, Permissions } from "@carbon/database/access";
import { floorRuleRefusal } from "@carbon/lib/production/floor";
import { loadStartGates } from "@carbon/lib/production/start-gates";
import { getLogger } from "@carbon/logger";
import { redirect } from "@carbon/utils/redirect";
import type { ComponentProps } from "react";
import type {
  LoaderFunctionArgs,
  MetaFunction,
  ShouldRevalidateFunction
} from "react-router";
import { useLoaderData, useParams } from "react-router";
import { AssemblyView } from "#/components/AssemblyView";
import { getCompanySettings } from "#/services/inventory.service";
import {
  getAssemblyPlaybackByOperationId,
  getJob,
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
import type { OperationWithDetails } from "#/services/types";
import { readScreenUnitHolds } from "#/services/unit-hold.server";
import { isFirstOperationOfMakeMethod } from "#/services/work-unit.server";
import { makeDurations } from "#/utils/durations";
import { type Handle, startGateRealtime } from "#/utils/handle";
import { recordMeta } from "#/utils/meta";
import { resolveOperationView } from "#/utils/operationView";
import { keepsPageForPartialIdTags } from "#/utils/partialIdTags";
import { path } from "#/utils/path";
import { operationUnits } from "#/utils/workUnit";

type ExpiredEntityPolicy = "Warn" | "Block" | "BlockWithOverride";

const logger = getLogger("mes", "assembly");

export const handle: Handle = {
  erpLink: ({ data }) =>
    data?.job?.id ? path.to.jobDetail(data.job.id) : undefined,
  realtime: [
    {
      // Stock of this operation's parts placed in, or taken from, a bin while
      // it is open: each part shows where it is now.
      table: "itemLedger",
      filter: ({ data }) => {
        const itemIds = [
          ...new Set(
            (data?.materials?.materials ?? [])
              .map((material: { itemId?: string | null }) => material.itemId)
              .filter((id: string | null | undefined): id is string => !!id)
          )
        ];
        return itemIds.length ? `itemId=in.(${itemIds.join(",")})` : false;
      }
    },
    ...startGateRealtime
  ]
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(
    [data?.operation?.jobReadableId, data?.operation?.description],
    "Assembly"
  );

/**
 * Log Completed saves its partial ID tags after the log: a reload first could
 * leave the page before they are saved (`keepsPageForPartialIdTags`).
 */
export const shouldRevalidate: ShouldRevalidateFunction = (args) =>
  keepsPageForPartialIdTags(args) ? false : args.defaultShouldRevalidate;

export async function loader({ request, params }: LoaderFunctionArgs) {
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
  const ownedOperation = await getJobOperationForCompany(
    serviceRole,
    operationId,
    companyId
  );
  const canOverrideComplete = holdsGate(
    permissions,
    Permissions.Production.Jobs.Full,
    companyId
  );
  if (!ownedOperation.data) {
    logger.warning("Operation not found in company", {
      companyId,
      operationId,
      error: ownedOperation.error
    });
    throw redirect(
      path.to.authenticatedRoot,
      await flash(request, error(ownedOperation.error, "Operation not found"))
    );
  }

  // One wave: everything below needs only ids the ownership check returned (or
  // chains on the operation / procedure read), so it is read before the
  // redirect checks rather than one step after another. A redirect discards
  // reads the page then never uses; the ids are the company's.
  const { jobId, jobMakeMethodId, jobOperationBatchId, operationType } =
    ownedOperation.data;

  // Redirect guard (ADR-0005): only Assembly operations render here. Anything else goes
  // back to the operation route (which renders its own view, or redirects again). Guards
  // only redirect kinds they don't serve, so no loop. Checked before the read wave.
  if (resolveOperationView(operationType) !== "assembly") {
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
  const eventsPromise = getProductionEventsForJobOperation(serviceRole, {
    operationId,
    userId
  });
  const workCenterPromise = operationPromise.then((result) => {
    const row = result.data?.[0];
    return row ? getWorkCenter(serviceRole, row.workCenterId, companyId) : null;
  });
  // Expiry policy for the issue-material modal — same source as the operation view.
  const companySettingsPromise = getCompanySettings(serviceRole, companyId);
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
    openEvent,
    isFirstOperation,
    isFirstOpenOperation,
    unitHolds,
    startGates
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
    eventsPromise,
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
    workCenterPromise,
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
    companySettingsPromise,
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
    // A failed read fails open; the timer Start re-checks on its own read.
    Promise.all([
      operationPromise,
      eventsPromise,
      companySettingsPromise,
      workCenterPromise
    ]).then(([operation, events, settings, workCenter]) => {
      const row = operation.data?.[0];
      return loadStartGates(serviceRole, {
        companyId,
        employeeId: userId,
        operation: {
          id: operationId,
          status: row?.operationStatus ?? null,
          workCenterId: row?.workCenterId ?? null,
          jobOperationBatchId: jobOperationBatchId ?? null
        },
        jobStatus: row?.jobStatus ?? null,
        hasTime: !!events.error || (events.data ?? []).length > 0,
        settings: settings.data,
        workCenter: workCenter?.data ?? null,
        permitted: (gate) => holdsGate(permissions, gate, companyId)
      });
    })
  ]);

  if (job.error)
    throw redirect(
      path.to.authenticatedRoot,
      await flash(request, error(job.error, "Failed to fetch job"))
    );
  if (operation.error)
    throw redirect(
      path.to.authenticatedRoot,
      await flash(request, error(operation.error, "Failed to fetch operation"))
    );

  const notOnFloor = await floorRuleRefusal(serviceRole, {
    jobId,
    jobStatus: job.data?.status ?? null,
    jobOperationBatchId: ownedOperation.data.jobOperationBatchId,
    companyId
  });
  if (notOnFloor) {
    throw redirect(
      path.to.authenticatedRoot,
      await flash(request, error(null, notOnFloor))
    );
  }

  const op = operation.data?.[0];
  if (!op) throw redirect(path.to.authenticatedRoot);
  // The early redirect used the ownership read's type; check the row this
  // page renders too.
  if (resolveOperationView(op.operationType) !== "assembly") {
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

  const requireTrackedMaterialsIssued =
    companySettings.data?.requireTrackedMaterialsIssued ?? false;

  // Resolve the unit the materials/consume target key off. Only serial/batch parents
  // bind per-unit tracked entities; inventory/non-inventory parents page purely by index,
  // so their stray inventory entities must NOT seed the unit axis. Navigable units are
  // capped to the operation quantity (a job can pre-generate extra serials). An explicit
  // ?trackedEntityId wins; otherwise honor the ?unit index, so client navigation to an
  // untracked unit isn't snapped back to unit 0.
  const allEntities = trackedEntities?.data ?? [];
  const opQty = Math.max(
    1,
    Math.round((op.operationQuantity as number) ?? allEntities.length)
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
    Math.round((op.quantityComplete as number) ?? 0)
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

  const workCenterRow = workCenter?.data as {
    id: string;
    name: string;
    isBlocked: boolean | null;
    blockingDispatchId: string | null;
    blockingDispatchReadableId: string | null;
  } | null;

  return {
    gates: startGates.gates,
    oneJobAtATime: startGates.oneJobAtATime,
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
    openEvent: openEvent.data ?? null,
    events: events.data ?? [],
    nonConformanceActions,
    expiredEntityPolicy,
    productionQuantities,
    workCenter: workCenterRow ?? null,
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
    assemblyPlayback
  };
}

export default function AssemblyRoute() {
  const { operationId } = useParams();
  if (!operationId) throw new Error("Operation ID is required");

  const data = useLoaderData<typeof loader>();
  // The generated DB types leave JSONB columns as `Json`; the slide annotations
  // are written exclusively by the ERP editors through slideAnnotationValidator,
  // so the view's narrowed pin type is the real runtime shape.
  const procedure = data.procedure as unknown as ComponentProps<
    typeof AssemblyView
  >["procedure"];
  return (
    // Keyed by operation: the unit the operator holds belongs to one operation.
    <AssemblyView
      key={operationId}
      {...data}
      procedure={procedure}
      operationId={operationId}
    />
  );
}
