// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { postingGate } from "@carbon/api/postings";
import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import {
  holdsGate,
  type PageGate,
  Permissions,
  refusalReason,
  userActor
} from "@carbon/database/access";
import { describeCause } from "@carbon/database/error-reason";
import { trackedEntityStatus } from "@carbon/database/lifecycle";
import { dispositionInspection } from "@carbon/database/quality";
import { hasEnabledScrapRule } from "@carbon/ee/approvals/scrap.server";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import { type ActionFunctionArgs, data } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import { erpPosting } from "#/services/erp";
import {
  correctionIdOfTarget,
  inspectionDispositionValidator,
  scrapApproverValidator
} from "#/services/models";
import {
  abilityBlockRefusal,
  finishJobOperation,
  insertScrapQuantity
} from "#/services/operations.service";
import {
  checkRequiredScans,
  checkStrictBackflush,
  completionIssueType,
  createInspectionRejectionIssue,
  getInspectionOutcomeState,
  postBulkCompletion,
  postSerialCompletions
} from "#/services/quality.server";
import { postScrapWithApproval } from "#/services/scrap-approval.server";
import { getSerialCompletionCandidates } from "#/utils/inspectionOutcome";
import { readOrigin, withOrigin } from "#/utils/origin";
import { path } from "#/utils/path";
import { reworkGate } from "#/utils/rework";

/**
 * One decision surface: the quality verdict carries its physical outcome.
 * Accept completes the remaining lot; Reject/Partial split the failed set
 * between Scrap (reason) and Rework (upstream target via trigger-rework's
 * routing clone — the cloned Inspection op re-inspects for free) — or record
 * only. The disposition is one-shot (requireOpen): postings can never re-run.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId, sessionUserId, permissions, role } =
    await authorize(request, Permissions.Quality.Inspections.Edit);
  const { id } = params;
  if (!id) throw new Error("id is required");

  const formData = await request.formData();
  const validation = await validator(inspectionDispositionValidator).validate(
    formData
  );
  if (validation.error) {
    return validationError(validation.error);
  }
  const approver = await validator(scrapApproverValidator).validate(formData);
  const {
    decision,
    operationId,
    scrapReasonId,
    targetOperationId,
    reworkReason,
    createNcr,
    nonConformanceTypeId,
    setupProductionEventId,
    laborProductionEventId,
    machineProductionEventId
  } = validation.data;
  const eventIds = {
    setupProductionEventId,
    laborProductionEventId,
    machineProductionEventId
  };
  // The page the inspection was opened from; Back keeps returning there.
  const origin = readOrigin(formData);
  const returnTo = withOrigin(path.to.inspection(operationId), origin);
  const fail = async (err: unknown, message: string): Promise<never> => {
    throw redirect(returnTo, await flash(request, error(err, message)));
  };

  const parseIds = (json: string | undefined): string[] => {
    if (!json) return [];
    try {
      const parsed = JSON.parse(json);
      return Array.isArray(parsed) ? parsed.filter(Boolean) : [];
    } catch {
      return [];
    }
  };
  const scrapEntityIds = parseIds(validation.data.scrapEntityIds);
  const reworkEntityIds = parseIds(validation.data.reworkEntityIds);

  const serviceRole = await getCarbonServiceRole();

  // ---------------------------------------------------------------
  // 1. Recompute every bucket fresh from the DB (form fields are
  //    operator intent, not trusted arithmetic) and validate.
  // ---------------------------------------------------------------
  const stateResult = await getInspectionOutcomeState(serviceRole, {
    inspectionId: id,
    companyId
  });
  if (stateResult.error !== null || !stateResult.data) {
    return fail(stateResult.error, stateResult.message ?? "Failed to load lot");
  }
  const state = stateResult.data;
  if (state.jobOperationId !== operationId) {
    return fail(null, "Operation does not match the inspection lot");
  }
  const refusal = await abilityBlockRefusal(serviceRole, {
    operationId: state.jobOperationId,
    employeeId: userId,
    companyId
  });
  if (refusal) {
    return fail(null, refusal);
  }

  const inspectedCount = state.samples.filter(
    (s) => s.status !== "Pending"
  ).length;
  const passedCount = state.samples.filter((s) => s.status === "Passed").length;
  const failedCount = state.samples.filter((s) => s.status === "Failed").length;
  const failedEntityIds = new Set(
    state.samples
      .filter((s) => s.status === "Failed")
      .map((s) => s.trackedEntityId)
      .filter((entityId): entityId is string => Boolean(entityId))
  );

  // Partial is the terminal mixed close — only meaningful when every unit has
  // its own verdict (the operational meaning of "inspect all").
  if (decision === "Partial") {
    if (
      inspectedCount < state.lotSize ||
      passedCount === 0 ||
      failedCount === 0
    ) {
      return fail(
        null,
        "Partial disposition requires every unit inspected with both passes and failures"
      );
    }
  }

  // Serial allocation checks: ids must be this lot's WIP, still open at this
  // operation, and each unit allocated to exactly one outcome.
  let completionCandidates: {
    trackedEntityId: string;
    inspectionSampleId: string | null;
  }[] = [];
  let completionQuantity = 0;
  let acceptedUnitIds: string[] | undefined;
  const scrapTotal = state.requiresSerialTracking
    ? scrapEntityIds.length
    : (validation.data.scrapQuantity ?? 0);
  const reworkTotal = state.requiresSerialTracking
    ? reworkEntityIds.length
    : (validation.data.reworkQuantity ?? 0);

  if (decision === "Accept" && scrapTotal + reworkTotal > 0) {
    return fail(null, "Accept cannot scrap or rework units");
  }

  if (state.requiresSerialTracking) {
    const allocated = new Set([...scrapEntityIds, ...reworkEntityIds]);
    if (allocated.size < scrapEntityIds.length + reworkEntityIds.length) {
      return fail(null, "A unit cannot be both scrapped and reworked");
    }
    for (const entityId of allocated) {
      if (!state.entityEligible(entityId)) {
        return fail(
          null,
          "An allocated unit is no longer open at this operation — reload and retry"
        );
      }
      if (decision === "Partial" && !failedEntityIds.has(entityId)) {
        return fail(null, "Partial can only scrap or rework failed units");
      }
    }
    if (decision === "Accept") {
      const accepted = getSerialCompletionCandidates(
        { ...state, entityEligible: (id) => state.entityEligible(id, true) },
        {
          includePending: true,
          includeSampleless: true,
          excludeEntityIds: failedEntityIds
        }
      );
      acceptedUnitIds = accepted.map((unit) => unit.trackedEntityId);
      completionCandidates = accepted.filter((unit) =>
        state.entityEligible(unit.trackedEntityId)
      );
    } else if (decision === "Partial") {
      completionCandidates = getSerialCompletionCandidates(state, {
        includePending: false,
        includeSampleless: false,
        excludeEntityIds: allocated
      });
    }
    completionQuantity = completionCandidates.length;
  } else {
    if (decision === "Partial" && scrapTotal + reworkTotal > failedCount) {
      return fail(null, "Allocation exceeds the failed unit count");
    }
    if (decision === "Accept") {
      completionQuantity = state.opRemaining;
    } else if (decision === "Partial") {
      completionQuantity = Math.max(
        0,
        passedCount - state.linkedProductionQuantity
      );
    }
  }

  // Clamp to the operation column's remaining quantity — escape-hatch menu
  // postings already recorded there can never be double-counted. Serial
  // divergence blocks (silently dropping identified units would lie).
  const postedTotal = completionQuantity + scrapTotal + reworkTotal;
  if (postedTotal > state.opRemaining) {
    if (state.requiresSerialTracking) {
      return fail(
        null,
        `Allocated units (${postedTotal}) exceed the operation's remaining quantity (${state.opRemaining}) — quantities were already recorded from the actions menu`
      );
    }
    return fail(
      null,
      `Allocation (${postedTotal}) exceeds the operation's remaining quantity (${state.opRemaining})`
    );
  }

  // The postings below run after the lot closes, which cannot be undone.
  // Refuse before the close an operator who may not make every one of them:
  // the gate is built from the postings' own rules (`postingGate`).
  const scrapping = scrapTotal > 0 && !!scrapReasonId;
  const reworking = reworkTotal > 0 && !!targetOperationId && !!reworkReason;
  const gates: PageGate[] = [
    ...(completionQuantity > 0 || scrapping
      ? [postingGate("issue", "jobOperationDryRun")]
      : []),
    ...(completionQuantity > 0
      ? [postingGate("issue", completionIssueType(state))]
      : []),
    ...(scrapping ? [postingGate("issue", "jobOperation")] : []),
    ...(reworking ? [reworkGate(targetOperationId!)] : [])
  ];
  const postingsGate = Permissions.all(...gates);
  if (!holdsGate(permissions, postingsGate, companyId)) {
    // What `authorize` flashes when it refuses a gate.
    return fail(
      {
        reason: refusalReason(
          postingsGate,
          userActor({ role, permissions }),
          companyId
        )
      },
      "Access Denied"
    );
  }

  // Required scans: the units this decision completes must hold their
  // tracked parts. Refuse before the lot closes; a closed lot cannot be
  // dispositioned again.
  const scanCheck = await checkRequiredScans(serviceRole, {
    jobOperationId: state.jobOperationId,
    quantity: completionQuantity,
    requiresSerialTracking: state.requiresSerialTracking,
    trackedEntityIds: completionCandidates.map((c) => c.trackedEntityId),
    companyId
  });
  if (scanCheck.message) {
    return fail(scanCheck.error, scanCheck.message);
  }

  // Strict backflush: refuse before the lot closes; a closed lot cannot be
  // dispositioned again.
  const backflushCheck = await checkStrictBackflush({
    jobOperationId: state.jobOperationId,
    quantity: completionQuantity + (scrapReasonId ? scrapTotal : 0),
    companyId,
    userId,
    client
  });
  if (backflushCheck.error) {
    return fail(backflushCheck.error, backflushCheck.message!);
  }

  // While a scrap rule is on, the database refuses a Scrap row from an API
  // role. The row then goes in as the system, and the production permission
  // its policy asks is checked here, before the lot closes. With no rule it is
  // the caller's own write.
  let scrapRuled = false;
  if (scrapping) {
    try {
      scrapRuled = await hasEnabledScrapRule(serviceRole, companyId);
    } catch (err) {
      return fail(
        err,
        "Could not check whether this scrap needs approval. Try again."
      );
    }
  }
  if (
    scrapRuled &&
    !holdsGate(permissions, Permissions.Production.Jobs.Create, companyId)
  ) {
    return fail(null, "You do not have permission to record scrap");
  }
  // A 4xx means no scrap row exists and removes the approval record; any other
  // status may have committed, so the record stays unconfirmed. The cause's
  // reason rides along, so the toast's second line still says why.
  const refused = (cause: unknown, message: string, status = 422) => ({
    data: null,
    error: { message, status, cause, reason: describeCause(cause) ?? undefined }
  });

  // The close and every posting up to the scrap row, which an approval rule
  // puts an approver's PIN in front of: a closed lot cannot ask again.
  const closeAndPost = async () => {
    // -------------------------------------------------------------
    // 2. Close the lot FIRST — the one-shot requireOpen update is the
    //    serialization point; a concurrent second POST dies here before
    //    any posting can re-run.
    // -------------------------------------------------------------
    const dispositionResult = await dispositionInspection(getDatabaseClient(), {
      id,
      decision,
      companyId,
      dispositionedBy: userId,
      serialAcceptance: acceptedUnitIds
        ? { acceptedUnitIds, failedUnitIds: [...failedEntityIds] }
        : undefined,
      requireSource: "Job Operation",
      requireOpen: true
    });
    if (dispositionResult.error) {
      // The engine's refusal names the rule, for the operator and the
      // approver who signed for the scrap.
      return refused(dispositionResult.error, dispositionResult.error.message);
    }

    // -------------------------------------------------------------
    // 3. Physical postings. Failures past this point leave the lot
    //    closed with partial postings — surfaced loudly; the ERP's
    //    productionQuantity records (and their links) self-heal the
    //    arithmetic for whatever is re-posted manually.
    // -------------------------------------------------------------
    if (completionQuantity > 0) {
      if (state.requiresSerialTracking) {
        const completions = await postSerialCompletions(serviceRole, {
          candidates: completionCandidates,
          jobOperationId: state.jobOperationId,
          jobMakeMethodId: state.operation.jobMakeMethodId,
          workCenterId: state.operation.workCenterId,
          inspectionId: id,
          eventIds,
          client,
          companyId,
          userId
        });
        if (completions.error) {
          return refused(
            completions.error,
            `Lot dispositioned, but completing units failed after ${completions.completed} of ${completionQuantity}`
          );
        }
      } else {
        const completion = await postBulkCompletion(
          serviceRole,
          client,
          state,
          {
            quantity: completionQuantity,
            eventIds,
            companyId,
            userId
          }
        );
        if (completion.error) {
          return refused(
            completion.error,
            `Lot dispositioned, but ${completion.message ?? "completing units failed"}`
          );
        }
      }
    }

    if (scrapping && scrapReasonId) {
      const scrapClient = scrapRuled ? serviceRole : client;
      const scrapResult = await insertScrapQuantity(scrapClient, {
        jobOperationId: state.jobOperationId,
        quantity: scrapTotal,
        scrapReasonId,
        inspectionId: id,
        ...eventIds,
        companyId,
        createdBy: userId
      });
      if (scrapResult.error) {
        return refused(
          scrapResult.error,
          "Lot dispositioned, but recording scrap failed",
          scrapResult.status
        );
      }
    }
    return { data: null, error: null };
  };

  if (scrapping) {
    const outcome = await postScrapWithApproval({
      request,
      companyId,
      userId,
      sessionUserId,
      subject: {
        type: "operation",
        jobOperationId: state.jobOperationId,
        quantity: scrapTotal,
        scrapReasonId
      },
      approver: approver.error ? {} : approver.data,
      post: closeAndPost
    });
    if (outcome.status === "approval-required") {
      return { scrapApproval: outcome.prompt };
    }
    if (outcome.status === "refused") {
      // The approval step refused before anything was recorded: the dialog
      // keeps the decision and what was typed, to send again. A posting
      // error may have dispositioned the lot, so it leaves the dialog.
      if (!outcome.error) {
        return data(
          { success: false, scrapRetry: true },
          await flash(request, error(null, outcome.message))
        );
      }
      return fail(outcome.error, outcome.message);
    }
  } else {
    const closed = await closeAndPost();
    if (closed.error) return fail(closed.error, closed.error.message);
  }

  const warnings: string[] = [];

  if (scrapping) {
    // Scrapped WIP serials leave the flow for good: Rejected keeps them out
    // of inventory and out of complete_job_to_inventory's release at the
    // last operation. Reworked units are NOT flipped — they continue through
    // the cloned branch.
    if (state.requiresSerialTracking && scrapEntityIds.length > 0) {
      const flip = await serviceRole
        .from("trackedEntity")
        .update({ status: "Rejected" })
        .in("id", scrapEntityIds)
        .eq("companyId", companyId)
        .in("status", trackedEntityStatus.from("Rejected"));
      if (flip.error) {
        warnings.push("failed to mark scrapped units Rejected");
      }
    }

    const backflush = await erpPosting(
      "issue",
      { companyId, userId, client },
      {
        id: state.jobOperationId,
        type: "jobOperation",
        quantity: scrapTotal
      }
    );
    if (backflush.error) {
      warnings.push("failed to issue materials for scrap");
    }
  }

  if (reworking) {
    // The target is an earlier operation, or one of the part's corrections.
    const jobCorrectionId = correctionIdOfTarget(targetOperationId);
    const shared = {
      jobId: state.jobId,
      triggeredAtJobOperationId: state.jobOperationId,
      reason: reworkReason,
      quantity: reworkTotal,
      trackedEntityIds: state.requiresSerialTracking
        ? reworkEntityIds
        : undefined,
      inspectionId: id
    };
    const rework = jobCorrectionId
      ? await erpPosting(
          "trigger-correction",
          { companyId, userId, client },
          { ...shared, jobCorrectionId }
        )
      : await erpPosting(
          "trigger-rework",
          { companyId, userId, client },
          { ...shared, targetJobOperationId: targetOperationId }
        );
    if (rework.error) {
      return fail(
        rework.error,
        "Lot dispositioned, but triggering rework failed"
      );
    }

    const recalculated = await erpPosting(
      "recalculate",
      { companyId, userId, client },
      {
        type: "jobRequirements",
        id: state.jobId
      }
    );
    if (recalculated.error) {
      warnings.push("failed to recalculate job requirements");
    }
  }

  // NCR is optional documentation — never required for scrap or rework.
  if (decision !== "Accept" && createNcr === "true") {
    const issue = await createInspectionRejectionIssue(serviceRole, {
      inspectionId: id,
      companyId,
      userId,
      nonConformanceTypeId
    });
    if (issue.error || issue.message) {
      warnings.push(issue.message ?? "failed to create quality issue");
    }
  }

  // Mirror complete.tsx: the quantity interceptor auto-flips Done when the
  // column sum reaches a positive target; the explicit finish covers
  // targetQuantity = 0 operations.
  const willBeFinished =
    (postedTotal > 0 || decision === "Accept") &&
    state.opAccounted + postedTotal >=
      (state.operation.targetQuantity ??
        state.operation.operationQuantity ??
        0);
  if (willBeFinished) {
    const finishResult = await finishJobOperation(
      { client: serviceRole, db: getDatabaseClient },
      { jobOperationId: state.jobOperationId, userId, companyId }
    );
    if (finishResult.error) {
      warnings.push("failed to finish the operation");
    }
  }

  const outcomes = [
    completionQuantity > 0 &&
      `${completionQuantity} unit${completionQuantity === 1 ? "" : "s"} completed`,
    scrapTotal > 0 && `${scrapTotal} scrapped`,
    reworkTotal > 0 && `${reworkTotal} sent to rework`
  ]
    .filter(Boolean)
    .join(", ");
  const headline =
    decision === "Accept"
      ? "Lot accepted"
      : decision === "Reject"
        ? "Lot rejected"
        : "Lot partially accepted";
  const message = outcomes ? `${headline} — ${outcomes}` : headline;

  if (warnings.length > 0) {
    throw redirect(
      willBeFinished ? (origin ?? path.to.authenticatedRoot) : returnTo,
      await flash(
        request,
        error(null, `${message}, but ${warnings.join("; ")}`)
      )
    );
  }

  throw redirect(
    willBeFinished ? (origin ?? path.to.authenticatedRoot) : returnTo,
    await flash(request, success(message))
  );
}
