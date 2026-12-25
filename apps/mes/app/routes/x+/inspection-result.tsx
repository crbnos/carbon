// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An operator enters one result of an Inspection step that records results
// by position. The same writer serves the API: `recordInspectionResult`.

import { jobStepRecordPermission } from "@carbon/api/postings";
import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { recordInspectionResult } from "@carbon/lib/production/inspection-results";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { z } from "zod";
import { getDatabaseClient } from "#/services/database.server";
import {
  abilityBlockRefusal,
  getCorrectionSuggestion
} from "#/services/operations.service";
import { queueStepRecordBackflush } from "#/services/step-record.server";

const json = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => {
    if (typeof value !== "string" || value.trim() === "") return undefined;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }, schema);

const resultEntryValidator = z.object({
  // Made once per open window, so a double submit records one result.
  idempotencyKey: z.string().min(8).max(200),
  jobOperationStepId: z.string().min(1),
  trackedEntityId: z.string().min(1).optional(),
  // The record set on screen: a part without serials keys its step records
  // by it. A serial unit's index comes from the unit.
  index: z.coerce.number().int().min(0).optional(),
  position: z.string().min(1).optional(),
  verdict: z.enum(["Pass", "Fail"]).optional(),
  failureReason: z.string().trim().min(1).max(500).optional(),
  metrics: json(z.record(z.string(), z.number().finite()).optional()),
  files: json(
    z
      .array(
        z.object({ captureId: z.string().min(1), path: z.string().min(1) })
      )
      .max(20)
      .optional()
  )
});

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  // Writes the result and its step record past RLS: the gate of an operator's
  // step record (`x+/record.tsx`), the page the ERP's `recordInspectionResult` checks.
  const { companyId, userId } = await authorize(
    request,
    jobStepRecordPermission
  );
  const form = Object.fromEntries(await request.formData());
  const parsed = resultEntryValidator.safeParse(
    Object.fromEntries(Object.entries(form).filter(([, v]) => v !== ""))
  );
  if (!parsed.success) {
    return data(
      { success: false },
      await flash(request, error(parsed.error, "The result is not complete"))
    );
  }
  const {
    jobOperationStepId,
    trackedEntityId,
    index,
    idempotencyKey,
    ...result
  } = parsed.data;
  const serviceRole = getCarbonServiceRole();

  const step = await serviceRole
    .from("jobOperationStep")
    .select("operationId")
    .eq("id", jobOperationStepId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (step.error) {
    return data(
      { success: false },
      await flash(request, error(step.error, "Failed to load the step"))
    );
  }
  const refusal = step.data
    ? await abilityBlockRefusal(serviceRole, {
        operationId: step.data.operationId,
        employeeId: userId,
        companyId
      })
    : null;
  if (refusal) {
    return data({ success: false }, await flash(request, error(null, refusal)));
  }

  const recorded = await recordInspectionResult(
    { db: getDatabaseClient(), client: serviceRole },
    {
      companyId,
      userId,
      channel: "mes",
      input: {
        ...result,
        idempotencyKey: `mes:${idempotencyKey}`,
        target: {
          jobOperationStepId,
          trackedEntityId: trackedEntityId ?? null,
          unitIndex: index ?? null
        },
        source: "mes"
      }
    }
  );
  if (recorded.error) {
    return data(
      { success: false },
      await flash(request, error(null, recorded.error.message))
    );
  }
  // Results that decide the unit record its step: as for an operator's
  // record, the step's untracked parts are issued, and a failed unit whose
  // step maps to a correction asks the operator to confirm it.
  const { outcome, replayed, result: row } = recorded.data;
  // Only a failed unit can match a correction.
  let correction = null;
  if (!replayed && outcome.passed !== null) {
    await queueStepRecordBackflush([jobOperationStepId], { companyId, userId });
  }
  if (!replayed && outcome.passed === false) {
    correction = await getCorrectionSuggestion(serviceRole, {
      jobOperationStepId,
      index: row.unitIndex,
      booleanValue: false,
      companyId
    });
  }
  return data(
    { success: true, correction },
    await flash(
      request,
      success(
        recorded.data.result.verdict === "Pass"
          ? "Result passed"
          : "Result failed"
      )
    )
  );
}
