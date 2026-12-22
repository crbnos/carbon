// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { postingGate } from "@carbon/api/postings";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { erpPosting } from "#/services/erp";
import {
  scrapApproverValidator,
  scrapTrackedEntityValidator
} from "#/services/models";
import {
  abilityBlockRefusal,
  getTrackedEntity
} from "#/services/operations.service";
import { postScrapWithApproval } from "#/services/scrap-approval.server";
import { resolveWorkUnit } from "#/services/work-unit.server";

export async function action({ request, params }: ActionFunctionArgs) {
  const { client, companyId, userId, sessionUserId } = await authorize(
    request,
    postingGate("issue", "scrapTrackedEntity")
  );

  const { trackedEntityId, materialId } = params;
  if (!materialId) throw new Error("Could not find materialId");
  if (!trackedEntityId) throw new Error("Could not find trackedEntityId");

  // Get optional parentId from query params
  const url = new URL(request.url);
  const parentTrackedEntityId = url.searchParams.get("parentId") || undefined;

  const formData = await request.formData();
  const validation = await validator(scrapTrackedEntityValidator).validate(
    formData
  );
  if (validation.error) {
    return validationError(validation.error);
  }

  const serviceRole = await getCarbonServiceRole();
  const material = await serviceRole
    .from("jobMaterial")
    .select("jobOperationId")
    .eq("id", materialId)
    .eq("companyId", companyId)
    .maybeSingle();
  // The parent is a unit of the operation (membership only: a subcomponent of
  // a unit done here can still be scrapped).
  const operationId =
    material.data?.jobOperationId ?? url.searchParams.get("operationId");
  let parentId = parentTrackedEntityId;
  if (parentTrackedEntityId) {
    if (!operationId) {
      return data(
        { success: false, message: "Failed to scrap entity" },
        { status: 400 }
      );
    }
    const work = await resolveWorkUnit({
      client: serviceRole,
      companyId,
      operationId,
      requestedUnitId: parentTrackedEntityId,
      mode: "member"
    });
    if (work.kind === "refuse") {
      return data({ success: false, message: work.message }, { status: 409 });
    }
    if (work.kind === "unit") parentId = work.unitId;
  }

  const refusal = material.data?.jobOperationId
    ? await abilityBlockRefusal(serviceRole, {
        operationId: material.data.jobOperationId,
        employeeId: userId,
        companyId
      })
    : null;
  if (refusal) {
    return data({ success: false, message: refusal }, { status: 403 });
  }

  const trackedEntity = await getTrackedEntity(client, trackedEntityId);
  if (trackedEntity.error) {
    return data(
      { success: false, message: "Failed to get tracked entity" },
      { status: 400 }
    );
  }

  const approver = await validator(scrapApproverValidator).validate(formData);
  const outcome = await postScrapWithApproval({
    request,
    companyId,
    userId,
    sessionUserId,
    subject: {
      type: "material",
      jobMaterialId: materialId,
      trackedEntityId,
      scrapReasonId: validation.data.scrapReasonId,
      notes: validation.data.notes
    },
    approver: approver.error ? {} : approver.data,
    // The entity's quantity the approval valued: the posting refuses one
    // that changed since.
    post: (valued) =>
      erpPosting(
        "issue",
        { companyId, userId, client },
        {
          trackedEntityId,
          materialId,
          parentTrackedEntityId: parentId!,
          type: "scrapTrackedEntity",
          scrapReasonId: validation.data.scrapReasonId,
          makeReplacement: validation.data.makeReplacement,
          expectedQuantity: valued?.quantity
        }
      )
  });

  if (outcome.status === "approval-required") {
    return { scrapApproval: outcome.prompt };
  }

  if (outcome.status === "refused") {
    return data(
      { success: false, message: outcome.message || "Failed to scrap entity" },
      { status: 400 }
    );
  }

  return { success: true, message: "Entity scrapped successfully" };
}
