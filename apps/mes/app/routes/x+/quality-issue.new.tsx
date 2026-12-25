// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { createQualityIssue } from "#/services/quality.server";
import { resolveWorkUnit } from "#/services/work-unit.server";
import { requestReferrer } from "#/utils/path";
import { queueOrHome } from "#/utils/queues";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, permissions, userId } = await authorize(
    request,
    Permissions.Quality.Issues.Create
  );
  const active = queueOrHome("active", permissions, companyId);
  const serviceRole = await getCarbonServiceRole();

  const formData = await request.formData();
  const jobOperationId = getRequiredFormValue(formData, "jobOperationId");
  const trackedEntityId = getOptionalFormValue(formData, "trackedEntityId");
  const userDescription = getOptionalFormValue(formData, "description");
  const nonConformanceTypeId = getOptionalFormValue(
    formData,
    "nonConformanceTypeId"
  );
  const priority = getOptionalFormValue(formData, "priority") as
    | "Low"
    | "Medium"
    | "High"
    | "Critical"
    | undefined;
  const quantity = normalizeQuantity(
    getOptionalFormValue(formData, "quantity")
  );

  if (!jobOperationId) {
    throw redirect(
      requestReferrer(request) ?? active,
      await flash(request, error(null, "Job operation is required"))
    );
  }

  const work = trackedEntityId
    ? await resolveWorkUnit({
        client: serviceRole,
        companyId,
        operationId: jobOperationId,
        requestedUnitId: trackedEntityId,
        mode: "member"
      })
    : null;
  if (work?.kind === "refuse") {
    throw redirect(
      requestReferrer(request) ?? active,
      await flash(request, error(null, work.message))
    );
  }

  const result = await createQualityIssue(serviceRole, {
    companyId,
    userId,
    jobOperationId,
    trackedEntityId: work?.kind === "unit" ? work.unitId : trackedEntityId,
    // The operator's free-text description doubles as the issue name (the
    // original MES behavior — the description body stays empty).
    name: userDescription,
    nonConformanceTypeId,
    priority,
    quantity
  });

  if (result.error || !result.data) {
    throw redirect(
      requestReferrer(request) ?? active,
      await flash(
        request,
        error(result.error, "Failed to create quality issue")
      )
    );
  }

  return success("Quality issue created");
}

function getRequiredFormValue(formData: FormData, key: string) {
  return (formData.get(key) as string | null)?.trim() ?? "";
}

function getOptionalFormValue(formData: FormData, key: string) {
  return (formData.get(key) as string | null)?.trim() || undefined;
}

function normalizeQuantity(value: string | undefined) {
  const quantity = Number(value ?? "1");
  return Number.isFinite(quantity) && quantity > 0 ? quantity : 1;
}
