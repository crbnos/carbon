// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { jobStepRecordPermission } from "@carbon/api/postings";
import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import {
  addInspectionSteps,
  type NewInspectionStep
} from "#/services/inspection-steps.service";

const logger = getLogger("mes", "steps-inspection");

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId } = await authorize(
    request,
    jobStepRecordPermission
  );

  const payload = await request.json();
  let insertedSteps: NewInspectionStep[] = [];
  if (Array.isArray(payload)) {
    // Rows are rebuilt from the fields the client is allowed to set (tenant and
    // audit columns come from the session), since the insert bypasses RLS.
    insertedSteps = payload
      .filter((step) => step?.companyId === companyId)
      .map((step) => ({
        operationId: String(step.operationId ?? ""),
        name: String(step.name ?? ""),
        ...(typeof step.sortOrder === "number"
          ? { sortOrder: step.sortOrder }
          : {}),
        nonConformanceActionId: step.nonConformanceActionId
          ? String(step.nonConformanceActionId)
          : null
      }));
    if (insertedSteps.length > 0) {
      const serviceRole = await getCarbonServiceRole();

      // The operation and action ids come from the request body: verify each
      // belongs to this company, one scoped query per id type.
      const operationIds = [
        ...new Set(insertedSteps.map((step) => step.operationId))
      ];
      const actionIds = [
        ...new Set(
          insertedSteps
            .map((step) => step.nonConformanceActionId)
            .filter((id): id is string => Boolean(id))
        )
      ];
      const [operations, actions] = await Promise.all([
        serviceRole
          .from("jobOperation")
          .select("id")
          .in("id", operationIds)
          .eq("companyId", companyId),
        actionIds.length
          ? serviceRole
              .from("nonConformanceActionTask")
              .select("id")
              .in("id", actionIds)
              .eq("companyId", companyId)
          : { data: [], error: null }
      ]);
      if (
        operations.error ||
        actions.error ||
        (operations.data ?? []).length !== operationIds.length ||
        (actions.data ?? []).length !== actionIds.length
      ) {
        logger.warning(
          "Inspection steps reference records outside the company",
          {
            companyId,
            operationIds,
            actionIds,
            error: operations.error ?? actions.error
          }
        );
        return data(
          { success: false, message: "Operation not found" },
          { status: 404 }
        );
      }

      try {
        await addInspectionSteps(getDatabaseClient(), {
          steps: insertedSteps,
          companyId,
          userId
        });
      } catch (error) {
        logger.error("Failed to add inspection steps", {
          companyId,
          operationIds,
          error
        });
        return data(
          {
            success: false,
            message:
              error instanceof Error
                ? error.message
                : "Failed to add inspection steps"
          },
          { status: 400 }
        );
      }

      return { success: true };
    } else {
      return { success: true };
    }
  } else {
    return data(
      { success: false, message: "Payload is not an array" },
      { status: 400 }
    );
  }
}
