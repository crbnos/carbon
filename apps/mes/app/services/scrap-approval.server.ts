// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { logAuthEvent } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { equals, round } from "@carbon/database/precision";
import type { ScrapApprovalPrompt, ScrapSubject } from "@carbon/ee/approvals";
import {
  authorizeScrapApprover,
  describeScraps,
  discardScrapApproval,
  failedScrapPostingSettlement,
  getScrapApprovalRequirement,
  hasScrapApprovalRules,
  markScrapApprovalPosted,
  recordScrapApprovals
} from "@carbon/ee/approvals/scrap.server";
import { verifyEmployeePin } from "@carbon/ee/console.server";
import { isServiceError } from "@carbon/errors";
import { getLogger } from "@carbon/logger";
import { getClientIp } from "@carbon/utils/headers";
import {
  countTerminalAttempt,
  GENERIC_PIN_ERROR,
  LOCKED_PIN_ERROR,
  pinLockout,
  pinLockoutKey,
  pinTerminalKey,
  refundTerminal,
  UNAVAILABLE_PIN_ERROR
} from "#/services/console-pin.server";
import { getDatabaseClient } from "#/services/database.server";

const logger = getLogger("mes", "scrap-approval");

export type ScrapPostingResult<T> = {
  data: T | null;
  /** `status` 4xx: the posting refused the scrap. Anything else may have posted. */
  error: { message: string; status?: number } | null;
};

/**
 * A `refused` outcome carries `error` only when the posting refused or
 * failed. Without it the approval step refused before anything was recorded,
 * and the same scrap can be sent again.
 */
export type ScrapApprovalOutcome<T> =
  | { status: "posted"; data: T | null }
  | { status: "approval-required"; prompt: ScrapApprovalPrompt }
  | { status: "refused"; message: string; error?: unknown };

/**
 * Posts a scrap from the shop floor, asking for an approver when a scrap
 * approval rule applies.
 *
 * 1. No enabled rule, or a value under every tier: `post` runs as before.
 * 2. A rule applies and the form names no approver: answers
 *    `approval-required` with the value and the approvers who may sign.
 * 3. An approver, their PIN and the value they were shown: checks the
 *    approver may sign this scrap (not the person recording it, offered at
 *    this tier: active, with a PIN), that the value is still the one shown,
 *    then the PIN under the console PIN budgets. Then it records the
 *    approval, posts, and marks it posted.
 * 4. A posting that refused the scrap (4xx, a quantity changed since it was
 *    valued included) removes the record. Any other failure may have posted
 *    (a timeout after the commit), so the record stays with no `postedAt`,
 *    unless `postedDespiteError` says it posted.
 * 5. A scrap that passed the rules before (`alreadyApproved`, a resumed
 *    batch completion) posts without asking, and marks the record it names
 *    posted once the posting succeeds.
 *
 * Parts scrapped together (a `parts` subject) are one approval of their
 * summed value, recorded as one scrap per line and settled together: the
 * posting books them in one transaction.
 */
export async function postScrapWithApproval<T>(args: {
  request: Request;
  companyId: string;
  /** The person recording the scrap (the pinned-in operator in console mode). */
  userId: string;
  /** The signed-in account of the tablet, for the terminal PIN budget. */
  sessionUserId: string;
  subject: ScrapSubject;
  approver: {
    approverId?: string;
    approverPin?: string;
    /** The estimated value the approver was shown. */
    approvedValue?: number;
  };
  /**
   * Posts the scrap. `valued` is the quantity the scrap was valued at, when
   * a rule is enabled: a posting that can bind to it scraps only that.
   */
  post: (valued?: { quantity: number }) => Promise<ScrapPostingResult<T>>;
  /**
   * Whether this scrap passed the rules before (a resumed batch completion),
   * with the approval to mark posted when the posting succeeds; null: ask.
   */
  alreadyApproved?: () => Promise<{ scrapRequestId: string | null } | null>;
  /** Whether a failed posting still committed the scrap; "unknown" keeps the record. */
  postedDespiteError?: () => Promise<boolean | "unknown">;
}): Promise<ScrapApprovalOutcome<T>> {
  const { companyId, userId } = args;
  const serviceRole = getCarbonServiceRole();
  const db = getDatabaseClient();

  const postAsBefore = async (valued?: {
    quantity: number;
  }): Promise<ScrapApprovalOutcome<T>> => {
    const posted = await args.post(valued);
    if (posted.error) {
      return {
        status: "refused",
        message: posted.error.message,
        error: posted.error
      };
    }
    return { status: "posted", data: posted.data };
  };

  const markPosted = (scrapRequestIds: string[]) =>
    markScrapApprovalPosted(db, {
      companyId,
      scrapRequestIds,
      userId
    }).catch((error) => {
      // The scrap posted and its approval is recorded; only the posted mark
      // is missing, which the list shows as not confirmed.
      logger.error("Failed to mark a scrap approval posted", {
        companyId,
        scrapRequestIds,
        error
      });
    });

  // A resume confirms the record its first attempt left unconfirmed.
  const postApprovedBefore = async (
    scrapRequestId: string | null
  ): Promise<ScrapApprovalOutcome<T>> => {
    const outcome = await postAsBefore();
    if (outcome.status === "posted" && scrapRequestId) {
      await markPosted([scrapRequestId]);
    }
    return outcome;
  };

  let requirement: Awaited<ReturnType<typeof getScrapApprovalRequirement>>;
  let scraps: Awaited<ReturnType<typeof describeScraps>>;
  try {
    // A resume confirms the approval its first attempt recorded, even if the
    // rules have been turned off since.
    const approvedBefore = args.alreadyApproved
      ? await args.alreadyApproved()
      : null;
    if (approvedBefore) {
      return await postApprovedBefore(approvedBefore.scrapRequestId);
    }
    if (!(await hasScrapApprovalRules(serviceRole, companyId))) {
      return await postAsBefore();
    }
    scraps = await describeScraps(db, companyId, args.subject);
    requirement = await getScrapApprovalRequirement(serviceRole, db, {
      companyId,
      recordedBy: userId,
      estimatedValue: round(
        scraps.reduce((sum, scrap) => sum + scrap.estimatedValue, 0)
      )
    });
  } catch (error) {
    // What is scrapped was refused (not this company's, not at this
    // operation): its reason, not a failed check.
    if (isServiceError(error) && error.status < 500) {
      logger.warning("Scrap refused before its approval check", {
        companyId,
        subject: args.subject.type,
        error
      });
      return { status: "refused", message: error.message };
    }
    // Fail closed: an unknown answer must not let the scrap through.
    logger.error("Failed to check scrap approval", {
      companyId,
      subject: args.subject.type,
      error
    });
    return {
      status: "refused",
      message: "Could not check whether this scrap needs approval. Try again."
    };
  }

  // Under every tier too, the posting scraps the quantity that was valued, a
  // zero included, so stock restored since is refused rather than scrapped
  // unapproved. Nothing to scrap asks no approver.
  const valued = {
    quantity: scraps.reduce((sum, scrap) => sum + scrap.quantity, 0)
  };
  if (!requirement.required || valued.quantity <= 0) {
    return postAsBefore(valued);
  }

  const prompt = (error?: string): ScrapApprovalOutcome<T> => ({
    status: "approval-required",
    prompt: {
      estimatedValue: requirement.estimatedValue,
      currencyCode: requirement.currencyCode,
      decimalPlaces: requirement.decimalPlaces,
      approvers: requirement.approvers,
      noApproverReason: requirement.noApproverReason,
      ...(error ? { error } : {})
    }
  });

  const { approverId, approverPin, approvedValue } = args.approver;
  if (!approverId || !approverPin) return prompt();

  let authority: Awaited<ReturnType<typeof authorizeScrapApprover>>;
  try {
    authority = await authorizeScrapApprover(serviceRole, {
      companyId,
      approverId,
      recordedBy: userId,
      estimatedValue: requirement.estimatedValue
    });
  } catch (error) {
    // Fail closed, and ask again: nothing was recorded or posted.
    logger.error("Failed to check a scrap approver's authority", {
      companyId,
      approverId,
      error
    });
    return prompt("Could not check this approver. Try again.");
  }
  if (authority.error) return prompt(authority.error.message);
  // The offered list is the one that knows the person is active and has a
  // PIN: a deactivated approver keeps both their PIN row and rule membership.
  if (!requirement.approvers.some((approver) => approver.id === approverId)) {
    return prompt("This person cannot approve this scrap.");
  }
  // What the approver signs is the value they were shown: a quantity changed
  // after the prompt, or a cost that moved, needs a new look.
  if (
    approvedValue === undefined ||
    !equals(approvedValue, requirement.estimatedValue)
  ) {
    return prompt(
      "The scrap changed since it was shown. Check the value, then enter the PIN again."
    );
  }

  let pinError: string | null;
  try {
    pinError = await checkApproverPin({
      request: args.request,
      companyId,
      approverId,
      pin: approverPin,
      sessionUserId: args.sessionUserId
    });
  } catch (error) {
    // The lockout store or the PIN read failed: no answer is a "no", and the
    // approver can enter the PIN again.
    logger.error("Failed to check a scrap approver's PIN", {
      companyId,
      approverId,
      error
    });
    return prompt("Could not check the PIN. Try again.");
  }
  if (pinError) return prompt(pinError);

  let scrapRequestIds: string[];
  try {
    const recorded = await recordScrapApprovals(db, {
      companyId,
      scraps,
      recordedBy: userId,
      approvedBy: approverId
    });
    scrapRequestIds = recorded.map((record) => record.scrapRequestId);
  } catch (error) {
    logger.error("Failed to record a scrap approval", { companyId, error });
    return {
      status: "refused",
      message: "Could not record the approval. The scrap was not posted."
    };
  }

  const posted = await args.post(valued);
  if (posted.error) {
    const refusedScrap =
      posted.error.status !== undefined &&
      posted.error.status >= 400 &&
      posted.error.status < 500;
    // A failed read of whether it posted is not a "no": the record stays.
    let committed: boolean | "unknown" = false;
    if (args.postedDespiteError) {
      try {
        committed = await args.postedDespiteError();
      } catch (error) {
        logger.error("Could not read whether a failed scrap posted", {
          companyId,
          scrapRequestIds,
          error
        });
        committed = "unknown";
      }
    }
    const settlement = failedScrapPostingSettlement({
      refused: refusedScrap,
      committed
    });
    if (settlement === "mark posted") {
      await markPosted(scrapRequestIds);
    } else if (settlement === "discard") {
      await discardScrapApproval(db, {
        companyId,
        scrapRequestIds
      }).catch((error) => {
        logger.error("Failed to remove the approval of a refused scrap", {
          companyId,
          scrapRequestIds,
          error
        });
      });
    } else {
      // Not a refusal: the ERP may have committed before the answer was
      // lost. The record stays, unconfirmed, rather than a posted scrap
      // with no approval.
      logger.warning("Scrap posting failed without a refusal; approval kept", {
        companyId,
        scrapRequestIds,
        status: posted.error.status
      });
    }
    return {
      status: "refused",
      message: posted.error.message,
      error: posted.error
    };
  }

  await markPosted(scrapRequestIds);
  return { status: "posted", data: posted.data };
}

/**
 * The approver's PIN, under the same per-person lockout and per-terminal
 * budgets as console pin-in, which refuse while Redis cannot count. Returns
 * the message to show, or null when the PIN is right.
 */
async function checkApproverPin(args: {
  request: Request;
  companyId: string;
  approverId: string;
  pin: string;
  sessionUserId: string;
}): Promise<string | null> {
  const { companyId, approverId } = args;
  const ip = getClientIp(args.request) ?? undefined;
  const lockoutKey = pinLockoutKey(companyId, approverId);
  const terminalKey = pinTerminalKey(companyId, args.sessionUserId);

  const terminal = await countTerminalAttempt(terminalKey);
  if (terminal === "unavailable") {
    logger.error("Redis is unavailable: refusing scrap approver PIN checks", {
      companyId
    });
    return UNAVAILABLE_PIN_ERROR;
  }
  if (terminal === "limited") {
    logAuthEvent("login_rate_limited", {
      userId: args.sessionUserId,
      companyId,
      ip,
      reason: "scrap approval PIN terminal rate limit"
    });
    return LOCKED_PIN_ERROR;
  }

  const attempt = await pinLockout.recordFailure(lockoutKey);
  if (attempt.unavailable) {
    await refundTerminal(terminalKey);
    logger.error("Redis is unavailable: refusing scrap approver PIN checks", {
      companyId
    });
    return UNAVAILABLE_PIN_ERROR;
  }
  if (attempt.locked) {
    await refundTerminal(terminalKey);
    logAuthEvent("login_locked", {
      userId: approverId,
      companyId,
      ip,
      reason: "scrap approval PIN locked",
      retryAfterSeconds: attempt.retryAfterSeconds,
      terminalUserId: args.sessionUserId
    });
    return LOCKED_PIN_ERROR;
  }

  // A check that did not run is no guess: both reservations are given back.
  const check = await verifyEmployeePin(getDatabaseClient(), {
    employeeId: approverId,
    companyId,
    pin: args.pin
  }).catch(async (error: unknown) => {
    await Promise.all([
      pinLockout.refund(lockoutKey),
      refundTerminal(terminalKey)
    ]);
    throw error;
  });

  if (!check.hasPin) {
    await Promise.all([
      pinLockout.reset(lockoutKey),
      refundTerminal(terminalKey)
    ]);
    return "This approver has no PIN. Ask an admin to set a console PIN for them.";
  }

  if (!check.valid) {
    logAuthEvent("login_failed", {
      userId: approverId,
      companyId,
      ip,
      reason: "scrap approval: incorrect PIN",
      terminalUserId: args.sessionUserId
    });
    return GENERIC_PIN_ERROR;
  }

  await Promise.all([
    pinLockout.reset(lockoutKey),
    refundTerminal(terminalKey)
  ]);
  return null;
}
