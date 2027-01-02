// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A quantity completed at an operation (`x+/complete.tsx`): the Log completed
// dialog of the operation view and the assembly view's completion. The route
// authenticates and passes its clients in.

import { error, success } from "@carbon/auth";
import { flash } from "@carbon/auth/session.server";
import type { Database } from "@carbon/database";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { validationError, validator } from "@carbon/form";
import {
  checkCompletion,
  postTrackedCompletion
} from "@carbon/lib/production/completion";
import {
  type FloorRefusal,
  floorRefusal
} from "@carbon/lib/production/refusal";
import { getLogger } from "@carbon/logger";
import { redirect } from "@carbon/utils/redirect";
import type { SupabaseClient } from "@supabase/supabase-js";
import { data } from "react-router";
import type { erpPosting } from "#/services/erp";
import {
  completeQuantityValidator,
  scrapApproverValidator,
  scrapQuantityValidator
} from "#/services/models";
import {
  abilityBlockRefusal,
  finishJobOperation,
  insertProductionQuantity
} from "#/services/operations.service";
import { autoPrintOperationLabel } from "#/services/printing.server";
import { checkStrictBackflush } from "#/services/quality.server";
import type { postScrapWithApproval } from "#/services/scrap-approval.server";
import { resolveWorkUnit } from "#/services/work-unit.server";
import { readOrigin, withOrigin } from "#/utils/origin";
import { path } from "#/utils/path";
import { insertProductionQuantityIfCurrent } from "./production-quantity.server";

const log = getLogger("mes");

export type CompleteDeps = {
  /** The caller's client. */
  client: SupabaseClient<Database>;
  /** The system: the completion's postings, once the route's Complete gate
   *  passed. The backflush they run is a side effect of the completion. */
  serviceRole: SupabaseClient<Database>;
  db: () => Kysely<KyselyDatabase>;
  post: typeof erpPosting;
};

export async function completeOperationQuantity(
  deps: CompleteDeps,
  {
    request,
    companyId,
    userId
  }: {
    request: Request;
    companyId: string;
    userId: string;
  }
) {
  const { serviceRole } = deps;
  const formData = await request.formData();
  const validation = await validator(completeQuantityValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  // The page the operation was opened from; finishing returns there.
  const origin = readOrigin(formData);
  // The tags dialog sends returnResult: it stays open after the log to save
  // its tags, so it needs the result, not a redirect. It shapes the answer
  // only, so no write or posting below sees it.
  const { returnResult, ...input } = validation.data;
  // With the flag, the dialog reads every answer (`readCompletion`): a logged
  // quantity, with the page to open next, any warning and the Production row
  // it recorded (its tags name it), or a failure. The dialog shows each one
  // itself, so no answer under the flag sets a toast: it would say it twice.
  const logged = (
    redirectTo: string | null,
    warning: string | null,
    productionQuantityId: string | null,
    init?: ResponseInit
  ) =>
    data(
      { completed: true as const, redirectTo, warning, productionQuantityId },
      init
    );
  // Nothing is recorded.
  const fail = async (result: ReturnType<typeof error>) => {
    if (returnResult) return data(result);
    return data({}, await flash(request, { ...result, flash: "error" }));
  };
  // The quantity is recorded, but a step after it failed (the material issue,
  // the finish): the dialog says so and saves its tags, and never offers to
  // log the quantity again.
  // The record itself can finish the operation (the quantity reaches its
  // target, and the database sets it Done), so the dialog names the next page
  // when it did: the reload's floor rule would otherwise leave the page before
  // the operator reads the warning.
  const failedAfterRecord = async (
    result: ReturnType<typeof error>,
    productionQuantityId: string | null
  ) => {
    if (!returnResult) {
      return data({}, await flash(request, { ...result, flash: "error" }));
    }
    const operation = await serviceRole
      .from("jobOperation")
      .select("status")
      .eq("id", validation.data.jobOperationId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (operation.error) {
      log.error("Failed to read whether the operation finished", {
        companyId,
        jobOperationId: validation.data.jobOperationId,
        error: operation.error
      });
      // Unknown: name this operation, so the dialog holds the page until
      // Close and then reloads it. The reload's floor rule leaves it if the
      // operation did finish; null would release the page to a realtime
      // reload before the operator reads the warning.
      return logged(
        withOrigin(path.to.operation(validation.data.jobOperationId), origin),
        result.message ?? null,
        productionQuantityId
      );
    }
    const done = operation.data?.status === "Done";
    return logged(
      done ? (origin ?? path.to.authenticatedRoot) : null,
      result.message ?? null,
      productionQuantityId
    );
  };
  const finished = async (productionQuantityId: string | null) => {
    const to = origin ?? path.to.authenticatedRoot;
    if (returnResult) return logged(to, null, productionQuantityId);
    return redirect(
      to,
      await flash(request, {
        ...success("Operation finished successfully"),
        flash: "success"
      })
    );
  };

  // A failure's cause is logged by `error`; a refusal the operator caused has none.
  const refusalError = (refusal: FloorRefusal) =>
    error(refusal.cause ?? null, refusal.message, {
      jobOperationId: validation.data.jobOperationId
    });
  const refused = (refusal: FloorRefusal) => fail(refusalError(refusal));

  const checked = await checkCompletion(serviceRole, {
    companyId,
    userId,
    jobOperationId: validation.data.jobOperationId,
    quantity: validation.data.quantity,
    trackingType: validation.data.trackingType || undefined,
    trackedEntityId: validation.data.trackedEntityId,
    productionEventIds: [
      validation.data.setupProductionEventId,
      validation.data.laborProductionEventId,
      validation.data.machineProductionEventId
    ].filter((id): id is string => Boolean(id))
  });
  if (!checked.ok) return refused(checked);
  const { operation, trackingType, trackedEntityId } = checked;

  if (trackingType && trackedEntityId) {
    // The posting records the quantity before the finish runs, so a refused
    // finish comes after the record.
    let finishRefused = false;
    // The Production row the posting recorded, kept for a finish it refuses.
    let productionQuantityId: string | null = null;
    const posted = await postTrackedCompletion(
      {
        post: async (input) => {
          const answer = await deps.post(
            "issue",
            { companyId, userId, client: serviceRole },
            input
          );
          const recorded = answer.data?.productionQuantityId;
          if (typeof recorded === "string") productionQuantityId = recorded;
          return answer;
        },
        finish: async (jobOperationId) => {
          const done = await finishJobOperation(
            { client: serviceRole, db: deps.db },
            {
              jobOperationId,
              userId,
              companyId
            }
          );
          if (!done.error) return { ok: true as const, warning: null };
          finishRefused = true;
          return "status" in done && done.status === 422
            ? floorRefusal("rule", done.error.message)
            : floorRefusal("internal", "Failed to finish operation", {
                cause: done.error
              });
        },
        // At the first or last operation (autoPrintOperationLabel decides).
        printLabel: ({ trackedEntityId, operation }) =>
          autoPrintOperationLabel({
            serviceRole,
            trackedEntityId,
            jobOperationId: operation.id,
            jobMakeMethodId: operation.jobMakeMethodId,
            workCenterId: operation.workCenterId ?? undefined,
            companyId,
            userId
          })
      },
      { ...checked, trackingType, trackedEntityId },
      input
    );
    if (!posted.ok) {
      return finishRefused
        ? failedAfterRecord(refusalError(posted), productionQuantityId)
        : refused(posted);
    }

    if (posted.done) return finished(productionQuantityId);

    if (trackingType === "Serial") {
      // Not finished: the client (useOperation for the operation view,
      // AssemblyView for assembly ops) decides how to advance: the next unit
      // on the first operation, or the scan/select picker on later ones.
      // Returning data keeps the just-completed unit in the URL and
      // revalidates the loader, so nothing races the client. `completed`
      // tells AssemblyView a success from a failure (an empty `{}`).
      return data(
        { completed: true },
        await flash(request, {
          ...success("Completed"),
          flash: "success"
        })
      );
    }

    if (returnResult) return logged(null, null, productionQuantityId);
    const operationPath = path.to.operation(validation.data.jobOperationId);
    return redirect(withOrigin(operationPath, origin));
  } else {
    const {
      trackedEntityId: _unit,
      trackingType: _trackingType,
      expectedQuantityComplete,
      ...d
    } = input;

    const check = await checkStrictBackflush({
      jobOperationId: validation.data.jobOperationId,
      quantity: validation.data.quantity,
      companyId,
      userId,
      client: serviceRole,
      post: deps.post
    });

    if (check.error) {
      return fail(error(check.error, check.message!));
    }

    let recorded: unknown;
    // The Production row this log recorded: the dialog's tags name it.
    let productionQuantityId: string | null = null;
    if (expectedQuantityComplete !== undefined) {
      // The page sent the completed quantity it showed: record the unit only
      // if no other request (a second tab, a resend) recorded it meanwhile.
      // A write past RLS: the route's gate (`jobCompletePermission`) is its permission.
      let inserted: Awaited<
        ReturnType<typeof insertProductionQuantityIfCurrent>
      >;
      try {
        inserted = await insertProductionQuantityIfCurrent(
          deps.db(),
          { ...d, companyId, createdBy: userId },
          expectedQuantityComplete
        );
      } catch (err) {
        log.error("Failed to record production quantity", {
          companyId,
          jobOperationId: operation.id,
          error: err
        });
        return fail(error(err, "Failed to record production quantity"));
      }
      if (!inserted) {
        log.info("Completion skipped: the unit is already recorded", {
          companyId,
          jobOperationId: operation.id,
          expectedQuantityComplete
        });
        return data({ alreadyRecorded: true });
      }
      if ("refused" in inserted) {
        return fail(error(null, inserted.refused));
      }
      recorded = [inserted];
      productionQuantityId = inserted.id;
    } else {
      const insertProduction = await insertProductionQuantity(deps, {
        ...d,
        companyId,
        createdBy: userId
      });

      if (insertProduction.error) {
        return fail(
          "status" in insertProduction && insertProduction.status === 422
            ? error(null, insertProduction.error.message)
            : error(
                insertProduction.error,
                "Failed to record production quantity"
              )
        );
      }
      recorded = insertProduction.data;
      productionQuantityId = insertProduction.data?.[0]?.id ?? null;
    }

    const issued = await deps.post(
      "issue",
      { companyId, userId, client: serviceRole },
      {
        id: validation.data.jobOperationId,
        type: "jobOperation",
        quantity: validation.data.quantity
      }
    );

    if (issued.error) {
      return failedAfterRecord(
        error(
          issued.error,
          `Units completed, but ${issued.error.message || "failed to issue materials"}`
        ),
        productionQuantityId
      );
    }

    if (checked.willFinish) {
      const finishOperation = await finishJobOperation(
        { client: serviceRole, db: deps.db },
        {
          jobOperationId: operation.id,
          userId,
          companyId
        }
      );

      if (finishOperation.error) {
        return failedAfterRecord(
          "status" in finishOperation && finishOperation.status === 422
            ? error(null, finishOperation.error.message)
            : error(finishOperation.error, "Failed to finish operation"),
          productionQuantityId
        );
      }

      return finished(productionQuantityId);
    }

    // The dialog says it was logged: a toast would say it twice.
    if (returnResult) return logged(null, null, productionQuantityId);
    const completed = await flash(request, {
      ...success("Successfully completed part"),
      flash: "success"
    });
    return data(recorded, completed);
  }
}

/**
 * A scrap quantity at an operation (`x+/scrap.tsx`). The route authenticates;
 * the posting runs as the caller, whose gate is the posting's own. A scrap
 * approval rule puts an approver's PIN in front of the posting
 * (`postWithApproval`).
 */
export async function scrapOperationQuantity(
  deps: Pick<CompleteDeps, "client" | "serviceRole" | "post"> & {
    postWithApproval: typeof postScrapWithApproval;
  },
  {
    request,
    companyId,
    userId,
    sessionUserId
  }: {
    request: Request;
    companyId: string;
    userId: string;
    /** The signed-in account of the tablet, for the terminal PIN budget. */
    sessionUserId: string;
  }
) {
  const formData = await request.formData();
  const validation = await validator(scrapQuantityValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const {
    trackedEntityId,
    jobOperationId,
    quantity,
    scrapReasonId,
    notes,
    setupProductionEventId,
    laborProductionEventId,
    machineProductionEventId
  } = validation.data;
  const approver = await validator(scrapApproverValidator).validate(formData);

  const { serviceRole } = deps;
  // A serial scrap names the unit the operator scanned or picked, open here.
  const work = await resolveWorkUnit({
    client: serviceRole,
    companyId,
    operationId: jobOperationId,
    requestedUnitId: trackedEntityId,
    mode: "require"
  });
  if (work.kind === "refuse") {
    return data({}, await flash(request, error(null, work.message)));
  }
  const scrapEntityId = work.kind === "unit" ? work.unitId : undefined;

  const refusal = await abilityBlockRefusal(serviceRole, {
    operationId: jobOperationId,
    employeeId: userId,
    companyId
  });
  if (refusal) {
    return data({}, await flash(request, error(null, refusal)));
  }

  // One transactional posting: Scrap productionQuantity row, BOM
  // backflush, tracked-entity terminal status + replacement serial spawn
  // (serial parents), Done-operation reopen / capacity top-up beyond the
  // planned allowance, and the WIP→scrap journal. A scrap approval rule puts
  // an approver's PIN in front of it.
  const outcome = await deps.postWithApproval({
    request,
    companyId,
    userId,
    sessionUserId,
    subject: {
      type: "operation",
      jobOperationId,
      quantity,
      trackedEntityId: scrapEntityId,
      scrapReasonId,
      notes
    },
    approver: approver.error ? {} : approver.data,
    post: () =>
      deps.post(
        "issue",
        { companyId, userId, client: deps.client },
        {
          type: "jobOperationScrap",
          jobOperationId,
          quantity,
          scrapReasonId,
          notes,
          setupProductionEventId,
          laborProductionEventId,
          machineProductionEventId,
          trackedEntityId: scrapEntityId
        }
      )
  });

  if (outcome.status === "approval-required") {
    return { scrapApproval: outcome.prompt };
  }

  if (outcome.status === "refused") {
    return data(
      {},
      await flash(
        request,
        error(
          outcome.error ?? null,
          // A posting failure keeps the fixed headline and reports its cause;
          // an approval refusal has no cause and its message is the reason.
          outcome.error ? "Failed to record scrap quantity" : outcome.message
        )
      )
    );
  }

  // The client (useOperation / AssemblyView) advances to the spawned
  // replacement serial the same way the complete flow does.
  return data(
    { scrapped: true, newTrackedEntityId: outcome.data?.newTrackedEntityId },
    await flash(request, success("Scrap quantity recorded successfully"))
  );
}
