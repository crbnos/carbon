// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { postingGate } from "@carbon/api/postings";
import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { issueTrackedMaterial } from "@carbon/lib/production/material-issue";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { erpPosting, issuePosting } from "#/services/erp";
import { issueTrackedEntityValidator } from "#/services/models";

const log = getLogger("mes");

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const payload = await request.json().catch(() => null);
  // A batch pick and a unit pick are different postings, so the body is read before `authorize`.
  const { client, userId, companyId } = await authorize(
    request,
    postingGate(
      "issue",
      payload?.batchId ? "trackedEntitiesToBatch" : "trackedEntitiesToOperation"
    )
  );

  const validation = issueTrackedEntityValidator.safeParse(payload);

  if (!validation.success) {
    return data(
      { success: false, message: "Failed to validate payload" },
      { status: 400 }
    );
  }

  const {
    jobOperationId,
    batchId,
    parentTrackedEntityId,
    jobOperationStepId,
    unitNumber,
    overrideExpired,
    overrideReason,
    allowOverIssue
  } = validation.data;
  const { materialId, itemId, children } = validation.data;

  if (batchId ? !itemId : !parentTrackedEntityId || !jobOperationId) {
    return data(
      { success: false, message: "Failed to validate payload" },
      { status: 400 }
    );
  }

  if (!batchId) {
    const issued = await issueTrackedMaterial(
      {
        serviceRole: getCarbonServiceRole(),
        post: issuePosting({ companyId, userId, client })
      },
      { companyId, userId },
      {
        jobOperationId: jobOperationId!,
        materialId,
        itemId,
        parentTrackedEntityId,
        children,
        jobOperationStepId,
        unitNumber,
        overrideExpired,
        overrideReason,
        allowOverIssue
      }
    );
    if (!issued.ok) {
      const { code, message, pickUnit } = issued;
      if (issued.cause) {
        log.error("Failed to issue material", {
          jobOperationId,
          error: issued.cause
        });
      }
      // A unit refusal, the operation not found included, asks for the unit.
      if (pickUnit !== undefined) {
        return data({ success: false, message, pickUnit }, { status: 409 });
      }
      if (code === "AbilityRequired") {
        return data({ success: false, message }, { status: 403 });
      }
      // The requirement is already filled: the dialog asks before issuing more.
      const overIssue = code === "OverIssue";
      return data({ success: false, message, overIssue }, { status: 400 });
    }
    return {
      success: true,
      message: "Material issued successfully",
      splitEntities: issued.splitEntities,
      warning: issued.warning
    };
  }

  // Batch mode: one pick for the whole operation batch. The posting splits the
  // picked lots pro-rata by each member's remaining requirement and records
  // per-member consumption, so costing and genealogy stay per job.
  const issued = await erpPosting(
    "issue",
    { companyId, userId, client },
    {
      type: "trackedEntitiesToBatch",
      batchId,
      itemId: itemId!,
      children,
      overrideExpired,
      overrideReason
    }
  );

  if (issued.error) {
    log.error("Failed to issue material", { error: issued.error });
    const message = issued.error.message || "Failed to issue material";
    // The requirement is already filled: the dialog asks before issuing more.
    const overIssue =
      "overIssue" in issued.error && issued.error.overIssue === true;
    return data({ success: false, message, overIssue }, { status: 400 });
  }

  const splitEntities = issued.data?.splitEntities || [];
  const warning = issued.data?.warning as string | undefined;

  // No label print on issue: the split child is CONSUMED (it departed into the
  // job) and consumed portions get no label; the surviving lineside entity
  // keeps its existing label.

  return {
    success: true,
    message: "Material issued successfully",
    splitEntities,
    warning
  };
}
