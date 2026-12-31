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

  // A failure's cause is logged by `error`; a refusal the operator caused has none.
  const refused = async (refusal: FloorRefusal) =>
    data(
      {},
      await flash(request, {
        ...error(refusal.cause ?? null, refusal.message, {
          jobOperationId: validation.data.jobOperationId
        }),
        flash: "error"
      })
    );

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
    const posted = await postTrackedCompletion(
      {
        post: (input) =>
          deps.post("issue", { companyId, userId, client: serviceRole }, input),
        finish: async (jobOperationId) => {
          const finished = await finishJobOperation(
            { client: serviceRole, db: deps.db },
            {
              jobOperationId,
              userId,
              companyId
            }
          );
          if (!finished.error) return { ok: true as const, warning: null };
          return "status" in finished && finished.status === 422
            ? floorRefusal("rule", finished.error.message)
            : floorRefusal("internal", "Failed to finish operation", {
                cause: finished.error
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
      validation.data
    );
    if (!posted.ok) return refused(posted);

    if (posted.done) {
      return redirect(
        origin ?? path.to.authenticatedRoot,
        await flash(request, {
          ...success("Operation finished successfully"),
          flash: "success"
        })
      );
    }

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

    const operationPath = path.to.operation(validation.data.jobOperationId);
    return redirect(withOrigin(operationPath, origin));
  } else {
    const {
      trackedEntityId: _unit,
      trackingType: _trackingType,
      expectedQuantityComplete,
      ...d
    } = validation.data;

    const check = await checkStrictBackflush({
      jobOperationId: validation.data.jobOperationId,
      quantity: validation.data.quantity,
      companyId,
      userId,
      client: serviceRole,
      post: deps.post
    });

    if (check.error) {
      return data(
        {},
        await flash(request, {
          ...error(check.error, check.message!),
          flash: "error"
        })
      );
    }

    let recorded: unknown;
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
        return data(
          {},
          await flash(request, {
            ...error(err, "Failed to record production quantity"),
            flash: "error"
          })
        );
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
        return data(
          {},
          await flash(request, {
            ...error(null, inserted.refused),
            flash: "error"
          })
        );
      }
      recorded = [inserted];
    } else {
      const insertProduction = await insertProductionQuantity(deps, {
        ...d,
        companyId,
        createdBy: userId
      });

      if (insertProduction.error) {
        return data(
          {},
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
      recorded = insertProduction.data;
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
      return data(
        {},
        await flash(request, {
          ...error(
            issued.error,
            `Units completed, but ${issued.error.message || "failed to issue materials"}`
          ),
          flash: "error"
        })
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
        return data(
          {},
          await flash(request, {
            ...("status" in finishOperation && finishOperation.status === 422
              ? error(null, finishOperation.error.message)
              : error(finishOperation.error, "Failed to finish operation")),
            flash: "error"
          })
        );
      }

      return redirect(
        origin ?? path.to.authenticatedRoot,
        await flash(request, {
          ...success("Operation finished successfully"),
          flash: "success"
        })
      );
    }

    return data(
      recorded,
      await flash(request, {
        ...success("Successfully completed part"),
        flash: "success"
      })
    );
  }
}

/** Whether a refused scrap left nothing behind: no posting error, or a 4xx one. */
function scrapSendableAgain(postingError: unknown): boolean {
  if (!postingError) return true;
  const { status } = postingError as { status?: unknown };
  return typeof status === "number" && status >= 400 && status < 500;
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
      // Nothing was scrapped: the approval step refused before recording, or
      // the posting refused (4xx) and its approval was removed. The dialog
      // keeps what was typed to send again.
      scrapSendableAgain(outcome.error)
        ? { success: false, scrapRetry: true }
        : {},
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
