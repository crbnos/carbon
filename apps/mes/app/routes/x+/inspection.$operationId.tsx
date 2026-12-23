// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { holdsGate } from "@carbon/database/access";
import {
  getOrCreateJobOperationInspection,
  getRecentInspectionGauges,
  prefillInspectionSamples,
  reconcileInspectionSamplingPlans
} from "@carbon/database/quality";
import { floorRuleRefusal } from "@carbon/lib/production/floor";
import { loadStartGates } from "@carbon/lib/production/start-gates";
import { getLogger } from "@carbon/logger";
import type { JSONContent } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { InspectionView } from "#/components/Inspection/InspectionView";
import { getDatabaseClient } from "#/services/database.server";
import {
  getJob,
  getJobMakeMethod,
  getJobOperationById,
  getMethodVersion,
  getProductionEventsForJobOperation,
  getProductionQuantitiesForJobOperation,
  getReworkCorrectionName,
  getTrackedEntitiesForOperation
} from "#/services/operations.service";
import {
  getInspection,
  getInspectionDocumentWithBalloons,
  getInspectionGauges,
  getInspectionMeasurements,
  getInspectionSamplingPlans,
  getIssueTypesList
} from "#/services/quality.service";
import type { InspectionSample, OperationWithDetails } from "#/services/types";
import { readUnitHolds } from "#/services/unit-hold.server";
import { makeDurations } from "#/utils/durations";
import { type Handle, startGateRealtime } from "#/utils/handle";
import { recordMeta } from "#/utils/meta";
import { resolveOperationView } from "#/utils/operationView";
import { path } from "#/utils/path";

export const handle: Handle = {
  erpLink: ({ data }) =>
    data?.job?.id ? path.to.jobDetail(data.job.id) : undefined,
  realtime: [
    {
      table: "inspection",
      filter: ({ data }) =>
        data?.inspection?.id ? `id=eq.${data.inspection.id}` : undefined
    },
    {
      table: "inspectionSample",
      filter: ({ data }) =>
        data?.inspection?.id
          ? `inspectionId=eq.${data.inspection.id}`
          : undefined
    },
    { table: "jobOperation", column: "id", param: "operationId" },
    ...startGateRealtime
  ]
};

const logger = getLogger("mes", "inspection");

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(
    [
      data?.inspection?.inspectionId ?? data?.operation?.jobReadableId,
      data?.operation?.description
    ],
    "Inspection"
  );

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { userId, companyId, permissions } = await authorize(request, {});

  const { operationId } = params;
  if (!operationId) throw new Error("Operation ID is required");

  const url = new URL(request.url);
  const serviceRole = await getCarbonServiceRole();

  // Every read below uses the service role, so prove the operation belongs to
  // this company before any of them runs.
  const scopedOperation = await serviceRole
    .from("jobOperation")
    .select(
      "id, jobId, jobOperationBatchId, jobMakeMethod(requiresSerialTracking)"
    )
    .eq("id", operationId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (scopedOperation.error || !scopedOperation.data) {
    logger.warning("Job operation not found for company", {
      companyId,
      operationId,
      error: scopedOperation.error
    });
    throw redirect(
      path.to.authenticatedRoot,
      await flash(
        request,
        error(scopedOperation.error, "Failed to fetch operation")
      )
    );
  }

  const [job, operation] = await Promise.all([
    getJob(serviceRole, scopedOperation.data.jobId),
    getJobOperationById(serviceRole, operationId)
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
    jobId: scopedOperation.data.jobId,
    jobStatus: job.data?.status ?? null,
    jobOperationBatchId: scopedOperation.data.jobOperationBatchId,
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

  // Redirect guard (ADR-0005): only Inspection operations render here.
  // Guards only redirect kinds they don't serve, so no loop.
  if (resolveOperationView(op.operationType) !== "inspection") {
    throw redirect(path.to.operation(operationId) + url.search);
  }

  // Lazy find-or-create of the inspection lot for this operation — mirrors
  // post-receipt lot creation (plan snapshot + per-feature plans from the
  // operation's inspectionDocumentId FK). Idempotent per (sourceDocument,
  // sourceDocumentLineId).
  const lot = await getOrCreateJobOperationInspection(getDatabaseClient(), {
    jobOperationId: operationId,
    companyId,
    userId
  });
  if (lot.error || !lot.data) {
    throw redirect(
      path.to.authenticatedRoot,
      await flash(request, error(lot.error, "Failed to create inspection"))
    );
  }

  // An "inspect all" serial lot gets every unit as a sample up front, so the
  // operator records results without scanning each one.
  // A failure only means the units are scanned in instead: log it and go on.
  const prefill = await prefillInspectionSamples(getDatabaseClient(), {
    inspectionId: lot.data.id,
    companyId,
    userId
  });
  if (prefill.error) {
    logger.error("Failed to prefill inspection samples", {
      companyId,
      inspectionId: lot.data.id,
      error: prefill.error
    });
  }

  const inspectionResult = await getInspection(serviceRole, lot.data.id);
  if (inspectionResult.error || !inspectionResult.data) {
    throw redirect(
      path.to.authenticatedRoot,
      await flash(
        request,
        error(inspectionResult.error, "Failed to fetch inspection")
      )
    );
  }
  const inspection = inspectionResult.data as any;

  // The lot references its document live: features added to the document
  // after lot creation get their per-lot plan rows resolved lazily.
  // A failure leaves the new features without a column: log it and go on.
  if (inspection.inspectionDocumentId) {
    const reconciled = await reconcileInspectionSamplingPlans(
      getDatabaseClient(),
      lot.data.id,
      companyId
    );
    if (reconciled.error) {
      logger.error("Failed to reconcile inspection sampling plans", {
        companyId,
        inspectionId: lot.data.id,
        error: reconciled.error
      });
    }
  }

  const makeMethodPromise = getJobMakeMethod(serviceRole, op.jobMakeMethodId);
  const [
    features,
    measurements,
    issueTypes,
    trackedEntities,
    jobMakeMethod,
    methodVersion,
    events,
    quantities,
    linkedQuantities,
    document,
    gauges,
    recentGauges,
    correctionName
  ] = await Promise.all([
    getInspectionSamplingPlans(serviceRole, lot.data.id, companyId),
    getInspectionMeasurements(serviceRole, lot.data.id, companyId),
    getIssueTypesList(serviceRole, companyId),
    getTrackedEntitiesForOperation(serviceRole, {
      jobId: scopedOperation.data.jobId,
      includeSerialOutputs:
        scopedOperation.data.jobMakeMethod?.requiresSerialTracking === true,
      operationId,
      jobMakeMethodId: op.jobMakeMethodId,
      companyId
    }),
    makeMethodPromise,
    makeMethodPromise.then((result) =>
      getMethodVersion(serviceRole, result.data, companyId, operationId)
    ),
    getProductionEventsForJobOperation(serviceRole, { operationId, userId }),
    getProductionQuantitiesForJobOperation(serviceRole, operationId),
    // Verdict-driven postings link back to their sample — the UI derives
    // "Complete passed (n)" from what is passed but not yet posted.
    serviceRole
      .from("productionQuantity")
      .select("id, type, quantity, inspectionSampleId")
      .eq("inspectionId", lot.data.id),
    inspection.inspectionDocumentId
      ? getInspectionDocumentWithBalloons(
          serviceRole,
          inspection.inspectionDocumentId
        )
      : Promise.resolve(null),
    getInspectionGauges(serviceRole, companyId, lot.data.id),
    getRecentInspectionGauges(getDatabaseClient(), {
      inspectionId: lot.data.id,
      companyId
    }),
    getReworkCorrectionName(serviceRole, op.reworkId, companyId)
  ]);

  const linkedProductionRows = (linkedQuantities.data ?? []).filter(
    (row) => row.type === "Production"
  );

  const productionQuantities = (quantities.data ?? []).reduce(
    (acc, curr) => {
      if (curr.type === "Scrap") acc.scrap += curr.quantity;
      else if (curr.type === "Production") acc.production += curr.quantity;
      else if (curr.type === "Rework") acc.rework += curr.quantity;
      return acc;
    },
    { scrap: 0, production: 0, rework: 0 }
  );

  // Sample column order must match the engine's required-feature derivation
  // (createdAt asc, id asc).
  const samples = (
    [...(inspection.inspectionSample ?? [])] as InspectionSample[]
  ).sort(
    (a, b) =>
      (a.createdAt ?? "").localeCompare(b.createdAt ?? "") ||
      a.id.localeCompare(b.id)
  );

  const requiresSerialTracking =
    jobMakeMethod.data?.requiresSerialTracking ?? false;
  if (trackedEntities.error || jobMakeMethod.error || linkedQuantities.error) {
    throw redirect(
      path.to.authenticatedRoot,
      await flash(
        request,
        error(
          trackedEntities.error ??
            jobMakeMethod.error ??
            linkedQuantities.error,
          "Failed to read the inspection's production units"
        )
      )
    );
  }
  const [holds, startGates] = await Promise.all([
    requiresSerialTracking
      ? readUnitHolds(serviceRole, {
          companyId,
          unitIds: (trackedEntities.data ?? []).map((unit) => unit.id)
        })
      : { data: {}, error: null },
    // A failed read fails open; the timer Start re-checks on its own read.
    loadStartGates(serviceRole, {
      companyId,
      employeeId: userId,
      operation: {
        id: operationId,
        status: op.operationStatus,
        workCenterId: op.workCenterId,
        jobOperationBatchId: scopedOperation.data.jobOperationBatchId
      },
      jobStatus: op.jobStatus ?? null,
      hasTime: !!events.error || (events.data ?? []).length > 0,
      permitted: (gate) => holdsGate(permissions, gate, companyId)
    })
  ]);
  if (holds.error) {
    throw redirect(
      path.to.authenticatedRoot,
      await flash(
        request,
        error(holds.error, "Failed to check the units on hold")
      )
    );
  }

  return {
    gates: startGates.gates,
    oneJobAtATime: startGates.oneJobAtATime,
    job: job.data,
    operation: makeDurations(op) as OperationWithDetails,
    methodVersion,
    correctionName,
    inspection,
    samples,
    features: features.data ?? [],
    measurements: measurements.data ?? [],
    gauges: gauges.data ?? [],
    recentGaugeIds: recentGauges.data ?? [],
    issueTypes: issueTypes.data ?? [],
    trackedEntities: trackedEntities.data ?? [],
    requiresSerialTracking,
    unitHolds: holds.data,
    requiresBatchTracking: jobMakeMethod.data?.requiresBatchTracking ?? false,
    events: events.data ?? [],
    productionQuantities,
    linkedSampleIds: linkedProductionRows
      .map((row) => row.inspectionSampleId)
      .filter((sampleId): sampleId is string => Boolean(sampleId)),
    linkedProductionQuantity: linkedProductionRows.reduce(
      (sum, row) => sum + (row.quantity ?? 0),
      0
    ),
    jobId: job.data.id ?? null,
    balloons: document?.data?.balloons ?? [],
    documentName: document?.data?.name ?? null,
    parameters: document?.data?.parameters ?? [],
    workInstruction: (document?.data?.workInstruction ??
      null) as JSONContent | null,
    pdfUrl: document?.data?.pdfUrl ?? null,
    model: document?.data?.model ?? null
  };
}

export default function InspectionRoute() {
  const { operationId } = useParams();
  if (!operationId) throw new Error("Operation ID is required");

  const data = useLoaderData<typeof loader>();
  // Keyed by operation: the auto-start decision and local state belong to one operation.
  return (
    <InspectionView key={operationId} {...data} operationId={operationId} />
  );
}
