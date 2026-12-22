// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { upsertInspectionSample } from "@carbon/database/quality";
import { validationError, validator } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import { inspectionSampleValidator } from "#/services/models";
import { abilityBlockRefusal } from "#/services/operations.service";

const logger = getLogger("mes", "inspection-lot-sample");

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId } = await authorize(
    request,
    Permissions.Quality.Inspections.Edit
  );
  const { id } = params;
  if (!id) throw new Error("id is required");

  const formData = await request.formData();
  // Quiet saves come from the measurement matrix's "Overall result" cells via
  // a raw fetch (no revalidation), so a flash cookie would surface as a stray
  // toast on the next navigation — suppress it and just return the sample id.
  const quiet = formData.get("quiet") === "true";
  const validation = await validator(inspectionSampleValidator).validate(
    formData
  );
  if (validation.error) return validationError(validation.error);

  if (validation.data.inspectionId !== id) {
    return data(
      { error: { message: "Inspection id mismatch" } },
      await flash(request, error(null, "Inspection id mismatch"))
    );
  }

  const db = getDatabaseClient();

  // A job-operation lot carries its operation as sourceDocumentLineId;
  // receipt lots have no operation to gate.
  const lot = await db
    .selectFrom("inspection")
    .select(["sourceDocument", "sourceDocumentLineId"])
    .where("id", "=", id)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  const refusal =
    lot?.sourceDocument === "Job Operation" && lot.sourceDocumentLineId
      ? await abilityBlockRefusal(await getCarbonServiceRole(), {
          operationId: lot.sourceDocumentLineId,
          employeeId: userId,
          companyId
        })
      : null;
  if (refusal) {
    return data(
      { error: { message: refusal } },
      await flash(request, error(null, refusal))
    );
  }

  // The sample write runs as the superuser and links the tracked entity, so
  // the entity must belong to this company.
  const { trackedEntityId } = validation.data;
  if (trackedEntityId) {
    const entity = await db
      .selectFrom("trackedEntity")
      .select("id")
      .where("id", "=", trackedEntityId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!entity) {
      logger.warning("Tracked entity not found for company", {
        companyId,
        inspectionId: id,
        trackedEntityId
      });
      return data(
        { error: { message: "Tracked entity not found" } },
        await flash(request, error(null, "Tracked entity not found"))
      );
    }
  }

  const result = await upsertInspectionSample(db, {
    ...validation.data,
    companyId,
    inspectedBy: userId
  });

  if (result.error) {
    return data(
      { error: result.error },
      await flash(request, error(result.error, "Failed to save sample"))
    );
  }

  if (quiet) {
    return data({ success: true, sampleId: result.data.id });
  }

  return data(
    { success: true, sampleId: result.data.id },
    await flash(request, success("Sample recorded"))
  );
}
