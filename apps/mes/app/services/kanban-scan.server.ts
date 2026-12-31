// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The kanban Start and Complete scans (`x+/start.$operationId.tsx`,
// `x+/end.$operationId.tsx`): a GET from the MES kanban wedge, the ERP kanban
// card or a printed traveler QR, or the POST of a camera scan's confirm. A
// scan names a unit only when the screen held one. The routes authenticate and
// pass their clients in.

import { error, success } from "@carbon/auth";
import { flash } from "@carbon/auth/session.server";
import type { Database } from "@carbon/database";
import type { PageGate } from "@carbon/database/access";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { evaluateLinesForSurface, isBlocked } from "@carbon/ee/rules.server";
import { abilityBlockMessage } from "@carbon/lib/production/ability";
import {
  refusedAsPaused,
  startMachineProductionEvent,
  startProductionEvent
} from "@carbon/lib/production/event-writes";
import { floorCheck, maintenanceRefusal } from "@carbon/lib/production/floor";
import { nextJobMessage } from "@carbon/lib/production/next-job";
import { serialCompletionSpawn } from "@carbon/lib/production/serial-units";
import { JOB_PAUSED_REFUSAL } from "@carbon/lib/production/shop-floor";
import { loadStartGates } from "@carbon/lib/production/start-gates";
import {
  stepOrderRefusal,
  stepOrderWarning
} from "@carbon/lib/production/step-order";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { erpPosting } from "#/services/erp";
import { productionEventType } from "#/services/models";
import {
  abilityBlockRefusal,
  finishJobOperation,
  getRequiredScanShortfall,
  getJobKanban,
  getScannedCompletion,
  getScannedOperation,
  getUnitSpawnFacts,
  insertProductionQuantity,
  postEndedProductionEvents
} from "#/services/operations.service";
import { autoPrintOperationLabel } from "#/services/printing.server";
import { checkStrictBackflush } from "#/services/quality.server";
import { assignSerialNumberOnFirstTouch } from "#/services/serial-number.server";
import { resolveWorkUnit } from "#/services/work-unit.server";
import {
  type CompleteScanUnit,
  completeScanConfirmation,
  completeScanQuantity,
  scannedKanbanId
} from "#/utils/kanban";
import { OUTSIDE_PROCESSING_REFUSAL } from "#/utils/operationView";
import { path } from "#/utils/path";

const logger = getLogger("mes", "kanban-scan");

export type StartScanDeps = {
  serviceRole: SupabaseClient<Database>;
  db: () => Kysely<KyselyDatabase>;
  /** Whether the caller holds a gate (the next-job bypass). */
  permitted: (gate: PageGate) => boolean | Promise<boolean>;
};

export type EndScanDeps = {
  client: SupabaseClient<Database>;
  serviceRole: SupabaseClient<Database>;
  post: typeof erpPosting;
  db: () => Kysely<KyselyDatabase>;
};

type ScanArgs = {
  request: Request;
  companyId: string;
  userId: string;
  operationId: string;
};

/**
 * What a scanned start or end link names, for the operator to confirm before
 * it writes. Throws a redirect to the operations list when the link names no
 * operation in this company.
 */
export async function scannedOperationConfirmation(
  client: SupabaseClient<Database>,
  {
    request,
    companyId,
    operationId
  }: Pick<ScanArgs, "request" | "companyId" | "operationId">
) {
  const operation = await getScannedOperation(client, operationId, companyId);
  if (operation.error || !operation.data) {
    throw redirect(
      path.to.operations,
      await flash(
        request,
        error(operation.error, "Operation not found", { operationId })
      )
    );
  }
  const item = operation.data.jobMakeMethod?.item;
  return {
    kanbanId: await scannedKanban(client, {
      url: new URL(request.url),
      jobId: operation.data.jobId,
      companyId
    }),
    description: operation.data.description,
    jobReadableId: operation.data.job?.jobId ?? null,
    itemReadableId: item?.readableIdWithRevision ?? null,
    itemName: item?.name ?? null,
    workCenterName: operation.data.workCenter?.name ?? null
  };
}

/**
 * The kanban ID the link names, when a card of the company with that ID is
 * linked to the operation's job: anyone can write an ID into a link, so one
 * that names no such card is not shown.
 */
async function scannedKanban(
  client: SupabaseClient<Database>,
  { url, jobId, companyId }: { url: URL; jobId: string; companyId: string }
): Promise<string | null> {
  const kanbanId = scannedKanbanId(url);
  if (!kanbanId) return null;
  const kanban = await getJobKanban(client, { kanbanId, jobId, companyId });
  if (kanban.error) {
    logger.warning("Could not read the kanban a scanned link names", {
      companyId,
      jobId,
      error: kanban.error
    });
    return null;
  }
  return kanban.data?.kanbanId ?? null;
}

/**
 * What confirming a scanned end link records, as `endOperationByScan` works
 * it out; null when it cannot be read, or the write would name no unit, and
 * the confirm then says nothing of it. A missing operation is
 * `scannedOperationConfirmation`'s 404.
 */
export async function scannedCompletion(
  client: SupabaseClient<Database>,
  {
    request,
    companyId,
    operationId
  }: Pick<ScanArgs, "request" | "companyId" | "operationId">
): Promise<{ quantity: number; finishes: boolean } | null> {
  const [operation, recorded] = await getScannedCompletion(
    client,
    operationId,
    companyId
  );
  if (operation.error || recorded.error) {
    logger.warning("Could not read what a scanned Complete records", {
      companyId,
      operationId,
      error: operation.error ?? recorded.error
    });
    return null;
  }
  if (!operation.data) return null;
  const scan = completeScanQuantity({
    completeAll: operation.data.completeAllOnScan ?? false,
    operationQuantity: operation.data.operationQuantity,
    targetQuantity: operation.data.targetQuantity,
    quantityReworked: operation.data.quantityReworked,
    completed: recorded.data.reduce((sum, row) => sum + row.quantity, 0)
  });
  const method = operation.data.jobMakeMethod;
  const tracked =
    method?.requiresSerialTracking || method?.requiresBatchTracking;
  // The write names a unit only for a tracked part with something to record.
  if (!tracked || scan.quantity === 0 || !operation.data.jobMakeMethodId) {
    return completeScanConfirmation(scan, { kind: "lot" });
  }
  const unit = await completeScanUnit(client, {
    request,
    companyId,
    operationId,
    jobMakeMethodId: operation.data.jobMakeMethodId,
    operationQuantity: operation.data.operationQuantity,
    serial: method.requiresSerialTracking
  });
  return unit ? completeScanConfirmation(scan, unit) : null;
}

/** The unit a scanned Complete's write works on, read as the write reads it. */
async function completeScanUnit(
  client: SupabaseClient<Database>,
  args: Pick<ScanArgs, "request" | "companyId" | "operationId"> & {
    jobMakeMethodId: string;
    operationQuantity: number | null;
    serial: boolean;
  }
): Promise<CompleteScanUnit | null> {
  const { companyId, operationId } = args;
  const work = await resolveWorkUnit({
    client,
    companyId,
    operationId,
    requestedUnitId: new URL(args.request.url).searchParams.get(
      "trackedEntityId"
    ),
    mode: "advance"
  });
  if (work.kind === "refuse") return { kind: "refused" };
  if (!args.serial || work.kind !== "unit") return { kind: "lot" };
  if (!work.isFirstOperation) return { kind: "serial", movesToNextUnit: false };

  const { unit, units } = await getUnitSpawnFacts(client, {
    unitId: work.unitId,
    jobMakeMethodId: args.jobMakeMethodId,
    companyId
  });
  if (unit.error || !unit.data || units.error) {
    logger.warning("Could not read whether a scanned Complete makes a unit", {
      companyId,
      operationId,
      error: unit.error ?? units.error
    });
    return null;
  }
  const { nextUnits } = serialCompletionSpawn({
    unitQuantity: Number(unit.data.quantity),
    unitConsumed: unit.data.status === "Consumed",
    units: units.count ?? 0,
    operationQuantity: args.operationQuantity
  });
  return { kind: "serial", movesToNextUnit: nextUnits > 0 };
}

/** The timer a start link's `?type=` names; Labor when it names none or another. */
export function scanStartType(url: URL): (typeof productionEventType)[number] {
  const type = url.searchParams.get("type");
  return productionEventType.find((known) => known === type) ?? "Labor";
}

/** Starts a timer on the operation (the kanban Start card). Throws a redirect. */
export async function startOperationByScan(
  deps: StartScanDeps,
  { request, companyId, userId, operationId }: ScanArgs
): Promise<never> {
  const url = new URL(request.url);
  const { serviceRole } = deps;
  const type = scanStartType(url);

  const jobOperation = await serviceRole
    .from("jobOperation")
    .select("*")
    .eq("id", operationId)
    .eq("companyId", companyId)
    .maybeSingle();

  if (jobOperation.error || !jobOperation.data) {
    throw redirect(
      path.to.authenticatedRoot,
      await flash(
        request,
        error(jobOperation.error, "Failed to fetch job operation")
      )
    );
  }

  // Subcontracted work runs at the supplier and is never startable here. Like
  // the floor rule below, this must run BEFORE the timer re-open.
  if (jobOperation.data.operationType === "Outside Processing") {
    throw redirect(
      path.to.authenticatedRoot,
      await flash(request, error(null, OUTSIDE_PROCESSING_REFUSAL))
    );
  }

  // Floor rule: an operation is startable iff it is floor-visible — a batched
  // op needs its batch released (not Planned); an unbatched op needs its job
  // released (Ready/In Progress/Paused). These guards must run BEFORE the
  // productionEvent re-open below so a not-released op never mutates timers.
  // The Start gates read the job status the floor check read, and are refused
  // in the order below.
  const floor = await floorCheck(serviceRole, {
    companyId,
    jobId: jobOperation.data.jobId,
    jobOperationBatchId: jobOperation.data.jobOperationBatchId
  });
  if (floor.refusal) {
    throw redirect(
      path.to.authenticatedRoot,
      await flash(request, error(null, floor.refusal))
    );
  }
  const { gates, stepOrderError } = await loadStartGates(serviceRole, {
    companyId,
    employeeId: userId,
    operation: jobOperation.data,
    jobStatus: floor.jobStatus,
    permitted: deps.permitted
  });

  // A paused job is on hold: its page opens, but no new time starts.
  if (gates.jobPaused) {
    throw redirect(
      path.to.operation(operationId),
      await flash(request, error(null, JOB_PAUSED_REFUSAL))
    );
  }

  // Workers take their work center's next job (`requireNextJob`); like the
  // floor rule, before any timer is touched.
  if (gates.nextJob) {
    throw redirect(
      path.to.authenticatedRoot,
      await flash(request, error(null, nextJobMessage(gates.nextJob)))
    );
  }

  // Step order, before any timer is touched. Under Warn the scan has no form
  // to confirm on, so it starts and flashes the warning.
  if (stepOrderError) {
    throw redirect(
      path.to.operation(operationId),
      await flash(
        request,
        error(stepOrderError, "Could not check this operation's earlier steps")
      )
    );
  }
  const outOfOrder = gates.stepOrder;
  if (outOfOrder?.policy === "Block") {
    throw redirect(
      path.to.operation(operationId),
      await flash(request, error(null, stepOrderRefusal(outOfOrder.steps)))
    );
  }

  // The unit the timer runs on, before any timer is touched. A later
  // operation with several open units and none named starts with no unit.
  const work = await resolveWorkUnit({
    client: serviceRole,
    companyId,
    operationId,
    requestedUnitId: url.searchParams.get("trackedEntityId"),
    mode: "start"
  });
  if (work.kind === "refuse") {
    throw redirect(
      path.to.operation(operationId),
      await flash(request, error(null, work.message))
    );
  }
  const trackedEntityId =
    work.kind === "unit" ? work.unitId : (work.lotId ?? null);

  // Re-open any still-running timers for this operation (touches updatedBy so
  // realtime subscribers refresh).
  await serviceRole
    .from("productionEvent")
    .update({
      endTime: null,
      updatedBy: userId
    })
    .eq("jobOperationId", operationId)
    .eq("companyId", companyId)
    .is("endTime", null);

  // Check if work center is blocked for maintenance
  if (gates.maintenance) {
    throw redirect(
      path.to.operation(operationId),
      await flash(
        request,
        error(maintenanceRefusal(gates.maintenance), "Work Center Blocked")
      )
    );
  }

  // Refuse when the process requires an ability the operator lacks and its
  // policy is Block
  const abilityRefusal = abilityBlockMessage(gates.ability);
  if (abilityRefusal) {
    throw redirect(
      path.to.operation(operationId),
      await flash(request, error(null, abilityRefusal))
    );
  }

  // Business-rule pre-flight (workCenter target, operationStart surface).
  // Hard errors abort; warnings flash but allow (loader-only flow has no
  // modal to ack against).
  if (jobOperation.data.workCenterId) {
    const acknowledged = url.searchParams.get("acknowledged") === "true";
    const ruleEval = await evaluateLinesForSurface({
      client: serviceRole,
      companyId,
      userId,
      targetType: "workCenter",
      surface: "operationStart",
      lines: [
        {
          lineId: operationId,
          itemId: null,
          workCenterId: jobOperation.data.workCenterId,
          operation: {
            id: operationId,
            itemId: null,
            quantity: jobOperation.data.operationQuantity ?? null,
            workInstructionId:
              (jobOperation.data as { workInstructionId?: string | null })
                .workInstructionId ?? null
          },
          quantity: jobOperation.data.operationQuantity ?? 0
        }
      ]
    });
    if (
      ruleEval.violations.length > 0 &&
      isBlocked(ruleEval.violations, acknowledged)
    ) {
      throw redirect(
        path.to.operation(operationId),
        await flash(
          request,
          error(
            ruleEval.violations[0]?.message ?? "Rule violation",
            "Cannot start operation"
          )
        )
      );
    }
  }

  // A machine has one machine time: a Machine start ends every open Machine
  // event on the work center (from any operator or the sensor) and, with a
  // device, the open unattributed time, in one transaction with the new
  // event. That write skips RLS; the route's gate is its permission.
  const machineWorkCenterId =
    type === "Machine" ? jobOperation.data.workCenterId : null;

  // A member of a running batch clocks the batch's shared timer, as the timer Start does.
  const inRunningBatch =
    floor.batchStatus === "Active" || floor.batchStatus === "Completing";
  const event = {
    type,
    jobOperationId: operationId,
    workCenterId: jobOperation.data.workCenterId!,
    jobOperationBatchId: inRunningBatch
      ? (jobOperation.data.jobOperationBatchId ?? undefined)
      : undefined,
    startTime: datetime.timestamp(),
    employeeId: userId,
    companyId,
    createdBy: userId
  };
  const writes = { client: serviceRole, serviceRole, db: deps.db };
  // Kept apart: a union of the two results drops the Machine one's fields
  // (subtype reduction), so its own fields are read from `machineStart`.
  const machineStart = machineWorkCenterId
    ? await startMachineProductionEvent(
        writes,
        { ...event, workCenterId: machineWorkCenterId },
        trackedEntityId || undefined,
        undefined,
        "mes_qr"
      )
    : null;
  const startEvent =
    machineStart ??
    (await startProductionEvent(
      writes,
      event,
      trackedEntityId || undefined,
      undefined,
      "mes_qr"
    ));

  // A pause committed after the gates read the job: the job's page opens, as
  // the gate's refusal above does.
  if (refusedAsPaused(startEvent.error)) {
    throw redirect(
      path.to.operation(operationId),
      await flash(request, error(null, JOB_PAUSED_REFUSAL))
    );
  }
  if (startEvent.error) {
    throw redirect(
      path.to.authenticatedRoot,
      await flash(
        request,
        // A busy machine is a refusal, not a failure: no cause is logged.
        machineStart?.busy
          ? error(null, machineStart.busy)
          : error(startEvent.error, "Failed to start event")
      )
    );
  }

  // A Machine start ends this operation's Setup and Labor timers, once the
  // Machine time is running. Every event ended here is posted.
  const ended = machineStart?.data ? [...machineStart.data.endedEventIds] : [];
  if (type === "Machine") {
    const endTime = datetime.timestamp();
    const setupAndLabor = await serviceRole
      .from("productionEvent")
      .update({ endTime, updatedAt: endTime, updatedBy: userId })
      .eq("jobOperationId", operationId)
      .eq("companyId", companyId)
      .in("type", ["Setup", "Labor"])
      .is("endTime", null)
      .select("id");
    if (setupAndLabor.error) {
      logger.error("Failed to end Setup and Labor at a Machine start", {
        companyId,
        operationId,
        error: setupAndLabor.error
      });
    }
    for (const row of setupAndLabor.data ?? []) ended.push(row.id);
  }
  await postEndedProductionEvents(serviceRole, {
    companyId,
    userId,
    ids: ended
  });

  // First touch: number the unit if it has no serial number yet.
  if (work.kind === "unit") {
    await assignSerialNumberOnFirstTouch({
      trackedEntityId: work.unitId,
      jobOperationId: operationId,
      companyId
    });
  }

  if (outOfOrder?.policy === "Warn") {
    throw redirect(
      path.to.operation(operationId),
      await flash(request, success(stepOrderWarning(outOfOrder.steps)))
    );
  }
  throw redirect(path.to.operation(operationId));
}

/** Completes a unit (or the scan's quantity) at the operation (the kanban Complete card). */
export async function endOperationByScan(
  deps: EndScanDeps,
  { request, companyId, userId, operationId }: ScanArgs
) {
  const url = new URL(request.url);
  const requestedUnitId = url.searchParams.get("trackedEntityId");
  const { client, serviceRole } = deps;

  const [jobOperation, productionQuantities] = await Promise.all([
    serviceRole
      .from("jobOperation")
      .select("*, ...process(completeAllOnScan)")
      .eq("id", operationId)
      .eq("companyId", companyId)
      .maybeSingle(),
    serviceRole
      .from("productionQuantity")
      .select("*")
      .eq("type", "Production")
      .eq("jobOperationId", operationId)
      .eq("companyId", companyId)
  ]);

  if (
    jobOperation.error ||
    !jobOperation.data ||
    !jobOperation.data.jobMakeMethodId
  ) {
    return redirect(
      path.to.authenticatedRoot,
      await flash(request, {
        ...error(jobOperation.error, "Failed to fetch job operation"),
        flash: "error"
      })
    );
  }

  const abilityRefusal = await abilityBlockRefusal(serviceRole, {
    operationId,
    employeeId: userId,
    companyId
  });
  if (abilityRefusal) {
    return redirect(
      path.to.operation(operationId),
      await flash(request, error(null, abilityRefusal))
    );
  }

  const completeAll = jobOperation.data?.completeAllOnScan ?? false;

  const jobMakeMethod = await serviceRole
    .from("jobMakeMethod")
    .select("*")
    .eq("id", jobOperation.data.jobMakeMethodId)
    .eq("companyId", companyId)
    .maybeSingle();

  if (jobMakeMethod.error || !jobMakeMethod.data) {
    return redirect(
      path.to.authenticatedRoot,
      await flash(
        request,
        error(jobMakeMethod.error, "Failed to fetch job make method")
      )
    );
  }

  const currentQuantity =
    productionQuantities.data?.reduce((acc, curr) => acc + curr.quantity, 0) ??
    0;

  const { quantity: quantityToComplete, finishes: willBeFinished } =
    completeScanQuantity({
      completeAll,
      operationQuantity: jobOperation.data.operationQuantity,
      targetQuantity: jobOperation.data.targetQuantity,
      quantityReworked: jobOperation.data.quantityReworked,
      completed: currentQuantity
    });

  const isTrackedEntity =
    jobMakeMethod.data.requiresSerialTracking ||
    jobMakeMethod.data.requiresBatchTracking;

  // The unit this scan completes: the one the screen held, the one left, or
  // the next in order on the first operation. A later operation never takes
  // the server's own pick: it asks for the unit.
  const work =
    isTrackedEntity && quantityToComplete > 0
      ? await resolveWorkUnit({
          client: serviceRole,
          companyId,
          operationId,
          requestedUnitId,
          mode: "advance"
        })
      : null;
  if (work?.kind === "refuse") {
    return redirect(
      requestedUnitId
        ? `${path.to.operation(operationId)}?trackedEntityId=${requestedUnitId}`
        : path.to.operation(operationId),
      await flash(request, error(null, work.message))
    );
  }
  const trackedEntityId =
    work?.kind === "unit"
      ? work.unitId
      : work?.kind === "none"
        ? (work.lotId ?? null)
        : null;
  const isFirstOperation = work?.kind === "unit" && work.isFirstOperation;

  // Business-rule pre-flight on operationFinish. Only fires when this scan
  // actually closes the operation (`willBeFinished`); transient quantity
  // events don't trigger finish rules.
  if (willBeFinished && jobOperation.data.workCenterId) {
    const acknowledged = url.searchParams.get("acknowledged") === "true";
    const ruleEval = await evaluateLinesForSurface({
      client: serviceRole,
      companyId,
      userId,
      targetType: "workCenter",
      surface: "operationFinish",
      lines: [
        {
          lineId: operationId,
          itemId: jobMakeMethod.data.itemId as string | null,
          workCenterId: jobOperation.data.workCenterId,
          operation: {
            id: operationId,
            itemId: jobMakeMethod.data.itemId as string | null,
            quantity: jobOperation.data.operationQuantity ?? null,
            workInstructionId:
              (jobOperation.data as { workInstructionId?: string | null })
                .workInstructionId ?? null
          },
          quantity: quantityToComplete
        }
      ]
    });
    if (
      ruleEval.violations.length > 0 &&
      isBlocked(ruleEval.violations, acknowledged)
    ) {
      return redirect(
        path.to.operation(operationId),
        await flash(
          request,
          error(
            ruleEval.violations[0]?.message ?? "Rule violation",
            "Cannot finish operation"
          )
        )
      );
    }
  }

  if (quantityToComplete > 0) {
    if (isTrackedEntity) {
      const shortfall = await getRequiredScanShortfall(serviceRole, {
        companyId,
        jobOperationId: jobOperation.data.id,
        trackedEntityId: trackedEntityId ?? undefined,
        parentIsSerial: jobMakeMethod.data.requiresSerialTracking,
        quantity: quantityToComplete
      });
      if (shortfall.message) {
        return redirect(
          trackedEntityId
            ? `${path.to.operation(operationId)}?trackedEntityId=${trackedEntityId}`
            : path.to.operation(operationId),
          await flash(request, error(null, shortfall.message))
        );
      }

      if (jobMakeMethod.data.requiresSerialTracking && trackedEntityId) {
        // The issue posts as the system: the Complete gate passed, and the
        // backflush it runs is a side effect (`conventions-services.md`).
        const response = await deps.post(
          "issue",
          { companyId, userId, client: serviceRole },
          {
            type: "jobOperationSerialComplete",
            quantity: 1,
            jobOperationId: jobOperation.data.id,
            trackedEntityId,
            notes: "Generated by QR code"
          }
        );

        if (response.error) {
          return redirect(
            path.to.operation(operationId),
            await flash(request, {
              ...error(
                response.error,
                response.error.message || "Failed to complete job operation"
              ),
              flash: "error"
            })
          );
        }

        const newTrackedEntityId = response.data?.newTrackedEntityId as
          | string
          | undefined;

        // Auto-print the unit label at the first or last operation (autoPrintOperationLabel decides).
        // Print the unit just completed, not the new reserved one.
        await autoPrintOperationLabel({
          serviceRole,
          trackedEntityId,
          jobOperationId: jobOperation.data.id,
          jobMakeMethodId: jobOperation.data.jobMakeMethodId,
          workCenterId: jobOperation.data.workCenterId ?? undefined,
          companyId,
          userId
        });

        if (newTrackedEntityId && isFirstOperation) {
          return redirect(
            `${path.to.operation(
              operationId
            )}?trackedEntityId=${newTrackedEntityId}`
          );
        }

        if (willBeFinished) {
          const finishOperation = await finishJobOperation(
            { client: serviceRole, db: deps.db },
            {
              jobOperationId: jobOperation.data.id,
              userId,
              companyId
            }
          );

          if (finishOperation.error) {
            return redirect(
              path.to.operation(operationId),
              await flash(
                request,
                error(finishOperation.error, "Failed to finish operation")
              )
            );
          }

          return redirect(
            path.to.authenticatedRoot,
            await flash(request, {
              ...success("Operation finished successfully"),
              flash: "success"
            })
          );
        }

        // Later operation: stay on the unit just completed. The view sees it
        // complete and asks for the next unit (scan or select).
        if (!isFirstOperation) {
          return redirect(
            `${path.to.operation(operationId)}?trackedEntityId=${trackedEntityId}`,
            await flash(request, {
              ...success("Completed"),
              flash: "success"
            })
          );
        }

        // Pre-split flow: the issue function did not spawn a new entity (all
        // units already exist), so advance to the next incomplete serial unit
        // for this operation. When none remain, fall through to the shared
        // "operation complete" redirect below.
        const next = await resolveWorkUnit({
          client: serviceRole,
          operationId,
          companyId,
          mode: "advance"
        });
        if (next.kind === "unit") {
          return redirect(
            `${path.to.operation(operationId)}?trackedEntityId=${next.unitId}`
          );
        }
      } else if (jobMakeMethod.data.requiresBatchTracking) {
        const response = await deps.post(
          "issue",
          { companyId, userId, client: serviceRole },
          {
            type: "jobOperationBatchComplete",
            quantity: quantityToComplete,
            jobOperationId: jobOperation.data.id,
            trackedEntityId: trackedEntityId!,
            notes: "Generated by QR code"
          }
        );

        if (response.error) {
          return redirect(
            path.to.operation(operationId),
            await flash(request, {
              ...error(
                response.error,
                response.error.message || "Failed to complete job operation"
              ),
              flash: "error"
            })
          );
        }

        // Auto-print the unit label at the first or last operation (autoPrintOperationLabel decides)
        if (trackedEntityId) {
          await autoPrintOperationLabel({
            serviceRole,
            trackedEntityId,
            jobOperationId: jobOperation.data.id,
            jobMakeMethodId: jobOperation.data.jobMakeMethodId,
            workCenterId: jobOperation.data.workCenterId ?? undefined,
            companyId,
            userId
          });
        }
      }
    } else {
      const shortfall = await getRequiredScanShortfall(serviceRole, {
        companyId,
        jobOperationId: jobOperation.data.id,
        parentIsSerial: false,
        quantity: quantityToComplete
      });
      if (shortfall.message) {
        return redirect(
          path.to.operation(operationId),
          await flash(request, error(null, shortfall.message))
        );
      }

      const check = await checkStrictBackflush({
        jobOperationId: operationId,
        quantity: quantityToComplete,
        companyId,
        userId,
        client: serviceRole,
        post: deps.post
      });

      if (check.error) {
        return redirect(
          path.to.operation(operationId),
          await flash(request, {
            ...error(check.error, check.message!),
            flash: "error"
          })
        );
      }

      const insertProduction = await insertProductionQuantity(
        { client, db: deps.db },
        {
          quantity: quantityToComplete,
          jobOperationId: jobOperation.data.id,
          notes: "Generated by QR code",
          companyId,
          createdBy: userId
        },
        "mes_qr"
      );

      if (insertProduction.error) {
        return redirect(
          path.to.operation(operationId),
          await flash(request, {
            ...("status" in insertProduction && insertProduction.status === 422
              ? error(null, insertProduction.error.message)
              : error(
                  insertProduction.error,
                  "Failed to record production quantity"
                )),
            flash: "error"
          })
        );
      }

      const issued = await deps.post(
        "issue",
        { companyId, userId, client: serviceRole },
        {
          id: operationId,
          type: "jobOperation",
          quantity: quantityToComplete
        }
      );

      if (issued.error) {
        return redirect(
          path.to.operation(operationId),
          await flash(request, {
            ...error(
              issued.error,
              `Units completed, but ${issued.error.message || "failed to issue materials"}`
            ),
            flash: "error"
          })
        );
      }
    }
  }

  if (willBeFinished) {
    const finishOperation = await finishJobOperation(
      { client: serviceRole, db: deps.db },
      {
        jobOperationId: jobOperation.data.id,
        userId,
        companyId
      }
    );

    if (finishOperation.error) {
      return redirect(
        path.to.operation(operationId),
        await flash(request, {
          ...error(finishOperation.error, "Failed to finish operation"),
          flash: "error"
        })
      );
    }

    return redirect(
      path.to.authenticatedRoot,
      await flash(request, {
        ...success("Operation finished successfully"),
        flash: "success"
      })
    );
  }

  return redirect(
    path.to.operation(operationId),
    await flash(request, {
      ...success("Successfully completed part"),
      flash: "success"
    })
  );
}
