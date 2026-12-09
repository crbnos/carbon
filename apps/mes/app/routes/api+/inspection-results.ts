// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// One unit's results on one step, with their metrics and files: what the
// results window shows. The step list carries only each result's verdict.

import { authorize } from "@carbon/auth/auth.server";
import {
  getUnitInspectionResults,
  type UnitInspectionResult
} from "@carbon/lib/production/inspection-results";
import type { LoaderFunctionArgs } from "react-router";
import { getDatabaseClient } from "#/services/database.server";

export async function loader({
  request
}: LoaderFunctionArgs): Promise<{ results: UnitInspectionResult[] }> {
  const { companyId } = await authorize(request, {});
  const url = new URL(request.url);
  const stepId = url.searchParams.get("stepId");
  const unitIndex = Number(url.searchParams.get("unitIndex"));
  if (!stepId || !Number.isInteger(unitIndex) || unitIndex < 0) {
    throw new Response("stepId and unitIndex are required", { status: 400 });
  }
  return {
    results: await getUnitInspectionResults(getDatabaseClient(), {
      companyId,
      jobOperationStepIds: [stepId],
      unitIndex
    })
  };
}
