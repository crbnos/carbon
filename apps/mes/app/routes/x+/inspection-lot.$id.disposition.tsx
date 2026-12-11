// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { trackedEntityStatus } from "@carbon/database/lifecycle";
import { dispositionInspection } from "@carbon/database/quality";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import { erpPosting } from "#/services/erp";
import {
  correctionIdOfTarget,
  inspectionDispositionValidator
} from "#/services/models";
import {
  abilityBlockRefusal,
  finishJobOperation,
  insertScrapQuantity
} from "#/services/operations.service";
import {
  checkRequiredScans,
  checkStrictBackflush,
  createInspectionRejectionIssue,
  getInspectionOutcomeState,
  inspectionPairingsMatch,
  postBulkCompletion,
  postSerialCompletions
} from "#/services/quality.server";
import { getSerialCompletionCandidates } from "#/utils/inspectionOutcome";
import { readOrigin, withOrigin } from "#/utils/origin";
import { path } from "#/utils/path";

/**
 * One decision surface: the quality verdict carries its physical outcome.
 * Accept completes the remaining lot; Reject/Partial split the failed set
 * between Scrap (reason) and Rework (upstream target via trigger-rework's
 * routing clone — the cloned Inspection op re-inspects for free) — or record
 * only. The disposition is one-shot (requireOpen): postings can never re-run.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(request, {
    "quality.inspections": "Edit"
  });
  const { id } = params;
  if (!id) throw new Error("id is required");

  const formData = await request.formData();
  const validation = await validator(inspectionDispositionValidator).validate(
    formData
  );
  if (validation.error) {
    return validationError(validation.error);
  }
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
      completionCandidates = accepted
        .filter((unit) => state.entityEligible(unit.trackedEntityId))
        .map((unit) => ({
          ...unit,
          pairingId: validation.data.pairings?.[unit.trackedEntityId]
        }));
    } else if (decision === "Partial") {
      completionCandidates = getSerialCompletionCandidates(state, {
        includePending: false,
        includeSampleless: false,
        excludeEntityIds: allocated
      }).map((unit) => ({
        ...unit,
        pairingId: validation.data.pairings?.[unit.trackedEntityId]
      }));
    }
    if (
      !inspectionPairingsMatch(
        state,
        [
          ...(acceptedUnitIds ?? []),
          ...completionCandidates.map((c) => c.trackedEntityId),
          ...scrapEntityIds,
          ...reworkEntityIds
        ],
        validation.data.pairings
      )
    ) {
      return fail(
        null,
        "A packed component has changed. Reopen the inspection and confirm the units."
      );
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
    userId
  });
  if (backflushCheck.error) {
    return fail(backflushCheck.error, backflushCheck.message!);
  }

  // Whether scrap goes through the pack-out path decides how the units are
  // posted. Decide it before the lot closes: a closed lot cannot be
  // dispositioned again, so a failed lookup must refuse here, not fall back
  // to the generic scrap path.
  const pairedScrap =
    state.requiresSerialTracking &&
    state.isJobOutput &&
    scrapTotal > 0 &&
    scrapEntityIds.length === scrapTotal
      ? await serviceRole.rpc("job_requires_serial_pairing", {
          p_job_id: state.jobId,
          p_company_id: companyId
        })
      : { data: false, error: null };
  if (pairedScrap.error) {
    return fail(pairedScrap.error, "Failed to read the job's pack-out mode");
  }

  // ---------------------------------------------------------------
  // 2. Close the lot FIRST — the one-shot requireOpen update is the
  //    serialization point; a concurrent second POST dies here before
  //    any posting can re-run.
  // ---------------------------------------------------------------
  const dispositionResult = await dispositionInspection(getDatabaseClient(), {
    id,
    decision,
    companyId,
    dispositionedBy: userId,
    serialAcceptance: acceptedUnitIds
      ? {
          acceptedUnitIds,
          failedUnitIds: [...failedEntityIds],
          pairings: validation.data.pairings ?? {}
        }
      : undefined,
    observedPairings: state.requiresSerialTracking
      ? {
          completingUnitIds: completionCandidates.map((c) => c.trackedEntityId),
          leavingUnitIds: [...scrapEntityIds, ...reworkEntityIds],
          pairings: validation.data.pairings ?? {}
        }
      : undefined,
    requireSource: "Job Operation",
    requireOpen: true
  });
  if (dispositionResult.error) {
    return fail(dispositionResult.error, "Failed to disposition lot");
  }

  // ---------------------------------------------------------------
  // 3. Physical postings. Failures past this point leave the lot
  //    closed with partial postings — surfaced loudly; the ERP's
  //    productionQuantity records (and their links) self-heal the
  //    arithmetic for whatever is re-posted manually.
  // ---------------------------------------------------------------
  const warnings: string[] = [];

  if (completionQuantity > 0) {
    if (state.requiresSerialTracking) {
      const completions = await postSerialCompletions(serviceRole, {
        candidates: completionCandidates,
        jobOperationId: state.jobOperationId,
        jobMakeMethodId: state.operation.jobMakeMethodId,
        workCenterId: state.operation.workCenterId,
        inspectionId: id,
        eventIds,
        companyId,
        userId
      });
      if (completions.error) {
        return fail(
          completions.error,
          `Lot dispositioned, but completing units failed after ${completions.completed} of ${completionQuantity}`
        );
      }
    } else {
      const completion = await postBulkCompletion(serviceRole, client, state, {
        quantity: completionQuantity,
        eventIds,
        companyId,
        userId
      });
      if (completion.error) {
        return fail(
          completion.error,
          `Lot dispositioned, but ${completion.message ?? "completing units failed"}`
        );
      }
    }
  }

  if (pairedScrap.data && scrapReasonId) {
    for (const [index, trackedEntityId] of scrapEntityIds.entries()) {
      const result = await erpPosting(
        "issue",
        { companyId, userId },
        {
          type: "jobOperationScrap",
          jobOperationId: state.jobOperationId,
          trackedEntityId,
          pairingId: validation.data.pairings?.[trackedEntityId],
          inspectionId: id,
          quantity: 1,
          scrapReasonId,
          ...eventIds
        }
      );
      if (result.error) {
        return fail(
          result.error,
          `Lot dispositioned, but recording scrap failed after ${index} of ${scrapTotal} units`
        );
      }
    }
  } else if (scrapTotal > 0 && scrapReasonId) {
    const scrapResult = await insertScrapQuantity(client, {
      jobOperationId: state.jobOperationId,
      quantity: scrapTotal,
      scrapReasonId,
      inspectionId: id,
      ...eventIds,
      companyId,
      createdBy: userId
    });
    if (scrapResult.error) {
      return fail(
        scrapResult.error,
        "Lot dispositioned, but recording scrap failed"
      );
    }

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
      { companyId, userId },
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

  if (reworkTotal > 0 && targetOperationId && reworkReason) {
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
      observedPairings: state.requiresSerialTracking
        ? Object.fromEntries(
            reworkEntityIds.flatMap((entityId) => {
              const pairingId = validation.data.pairings?.[entityId];
              return pairingId ? [[entityId, pairingId]] : [];
            })
          )
        : undefined,
      inspectionId: id
    };
    const rework = jobCorrectionId
      ? await erpPosting(
          "trigger-correction",
          { companyId, userId },
          { ...shared, jobCorrectionId }
        )
      : await erpPosting(
          "trigger-rework",
          { companyId, userId },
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
      { companyId, userId },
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
    const finishResult = await finishJobOperation(serviceRole, {
      jobOperationId: state.jobOperationId,
      userId,
      companyId
    });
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
      willBeFinished ? (origin ?? path.to.operations) : returnTo,
      await flash(
        request,
        error(null, `${message}, but ${warnings.join("; ")}`)
      )
    );
  }

  throw redirect(
    willBeFinished ? (origin ?? path.to.operations) : returnTo,
    await flash(request, success(message))
  );
}
