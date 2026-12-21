// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import type { Database } from "@carbon/database";
import { createMaterialRequest } from "@carbon/database/material-request";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ActionFunctionArgs } from "react-router";
import { userContext } from "#/context";
import { materialRequestValidator } from "#/services/models";
import { resolveWorkUnit } from "#/services/work-unit.server";
import { requestReferrer } from "#/utils/path";
import { queueOrHome } from "#/utils/queues";

export async function action({ request, context }: ActionFunctionArgs) {
  assertIsPost(request);
  // The user's own client: the materialRequest RLS policy decides who may
  // raise a request.
  const { client, companyId, permissions, userId } = await authorize(
    request,
    {}
  );
  const active = queueOrHome("active", permissions, companyId);

  const formData = await request.formData();
  const validation = await validator(materialRequestValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const {
    jobOperationId,
    itemId,
    jobMaterialId,
    quantity,
    note,
    parentTrackedEntityId
  } = validation.data;

  const refuse = async (message: string | null) =>
    redirect(
      requestReferrer(request) ?? active,
      await flash(
        request,
        error(message, "Failed to request material", { jobOperationId })
      )
    );

  const unit = itemId
    ? await requestUnit(client, {
        companyId,
        jobOperationId,
        itemId,
        requestedUnitId: parentTrackedEntityId ?? null
      })
    : { unitId: null };
  if ("refusal" in unit) throw await refuse(unit.refusal);

  const result = await createMaterialRequest(client, {
    companyId,
    userId,
    jobOperationId,
    itemId,
    jobMaterialId,
    quantity,
    note,
    parentTrackedEntityId: unit.unitId,
    fallbackLocationId: context.get(userContext)?.locationId
  });

  if (result.error || !result.data) throw await refuse(result.error);

  return success("Material requested");
}

/**
 * The unit a request's serial or batch part goes into, so delivering it
 * issues the lot as a station scan does: the serial the operator has open, or
 * the job's lot. Another part, a tool or fixture, or a batched run names none,
 * and its lots are scanned in at the station.
 */
async function requestUnit(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    jobOperationId: string;
    itemId: string;
    requestedUnitId: string | null;
  }
): Promise<{ unitId: string | null } | { refusal: string }> {
  const [item, operation] = await Promise.all([
    client
      .from("item")
      .select("type, itemTrackingType")
      .eq("id", args.itemId)
      .eq("companyId", args.companyId)
      .maybeSingle(),
    client
      .from("jobOperation")
      .select("jobMakeMethodId, jobOperationBatchId")
      .eq("id", args.jobOperationId)
      .eq("companyId", args.companyId)
      .maybeSingle()
  ]);
  if (item.error || operation.error) {
    return { refusal: "Could not check the unit. Try again." };
  }
  const tracked =
    item.data?.itemTrackingType === "Serial" ||
    item.data?.itemTrackingType === "Batch";
  const lent = item.data?.type === "Tool" || item.data?.type === "Fixture";
  if (
    !tracked ||
    lent ||
    !operation.data ||
    operation.data.jobOperationBatchId
  ) {
    return { unitId: null };
  }

  const work = await resolveWorkUnit({
    client,
    companyId: args.companyId,
    operationId: args.jobOperationId,
    requestedUnitId: args.requestedUnitId,
    mode: "require"
  });
  if (work.kind === "refuse") return { refusal: work.message };
  if (work.kind === "unit") return { unitId: work.unitId };

  // Not a serial part: the lot on the operator's screen, if it is this
  // operation's and still open.
  const { jobMakeMethodId } = operation.data;
  if (!args.requestedUnitId || !jobMakeMethodId) return { unitId: null };
  const lot = await client
    .from("trackedEntity")
    .select("id")
    .eq("id", args.requestedUnitId)
    .eq("companyId", args.companyId)
    .eq("attributes->>Job Make Method", jobMakeMethodId)
    .not("status", "in", "(Consumed,Scrapped)")
    .maybeSingle();
  if (lot.error) return { refusal: "Could not check the unit. Try again." };
  return { unitId: lot.data?.id ?? null };
}
