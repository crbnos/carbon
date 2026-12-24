// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { jobCompletePermission } from "@carbon/api/postings";
import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { abilityBlockRefusal } from "#/services/operations.service";
import {
  getPartialIdTagOperation,
  voidPartialIdTag
} from "#/services/partial-id-tags.service";

const logger = getLogger("mes", "partial-id-tag-void");

/**
 * Voids an Active partial ID tag, from the tag list. A void tag stays, with
 * who voided it and when, and is never printed again.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  // The gate the save has (Log Completed's): a void retires the evidence a
  // save creates, so only who may log a quantity may void its tag. The void is
  // scoped to the company and names the status it moves from.
  const { companyId, userId } = await authorize(request, jobCompletePermission);
  const { id } = params;
  if (!id) {
    logger.warning("Partial ID tag void refused: no id", { companyId });
    return data(
      { success: false as const, message: "Missing partial ID tag" },
      { status: 400 }
    );
  }

  const serviceRole = getCarbonServiceRole();

  // Every production write refuses under an ability Block: the tag's
  // operation is the one whose process asks for it. A tag whose operation
  // was deleted names none, and voids.
  const tag = await getPartialIdTagOperation(serviceRole, { id, companyId });
  if (tag.error) {
    logger.error("Failed to read the partial ID tag to void", {
      companyId,
      partialIdTagId: id,
      error: tag.error
    });
    return data(
      { success: false as const, message: "Failed to void the tag" },
      { status: 500 }
    );
  }
  const operationId = tag.data?.jobOperationId;
  const blocked = operationId
    ? await abilityBlockRefusal(serviceRole, {
        operationId,
        employeeId: userId,
        companyId
      })
    : null;
  if (blocked) {
    logger.warning("Partial ID tag void refused: {message}", {
      companyId,
      partialIdTagId: id,
      message: blocked
    });
    return data({ success: false as const, message: blocked }, { status: 403 });
  }

  // No API caller updates a tag; the write is scoped to the company. It
  // checks only the company, not who saved the tag nor its job's status: a
  // tag is acted on by its id alone, as the ERP Print Manager's reprint
  // (`reprintPrintJob`) reads it, and any operator who may log may void one.
  const voided = await voidPartialIdTag(serviceRole, {
    id,
    companyId,
    userId,
    at: datetime.timestamp()
  });
  if (voided.isErr()) {
    const refused = voided.error;
    // A refusal the operator caused is a warning; a failure is an error, its
    // cause logged and never sent (`refusal` answers its generic message).
    if (refused.status >= 500) {
      logger.error("Failed to void the partial ID tag", {
        companyId,
        partialIdTagId: id,
        error: refused.cause ?? refused
      });
    } else {
      logger.warning("Partial ID tag void refused: {message}", {
        companyId,
        partialIdTagId: id,
        message: refused.message
      });
    }
    return data(
      { success: false as const, message: refused.message },
      { status: refused.status }
    );
  }
  return data({ success: true as const, message: "Tag voided" });
}
