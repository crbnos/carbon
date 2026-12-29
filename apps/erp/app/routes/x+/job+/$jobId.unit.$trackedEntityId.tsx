// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { traceabilityCorrectionValidator } from "~/modules/production/production.models";
import UnitTraceability from "~/modules/production/ui/Jobs/UnitTraceability";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Production.TraceabilityCorrections.View
  );
  const { jobId, trackedEntityId } = params;
  if (!jobId || !trackedEntityId) throw new Error("Could not find the unit");

  const traceability = await api.production.getUnitTraceability({
    trackedEntityId
  });
  if (traceability.error || traceability.data.unit.jobId !== jobId) {
    throw redirect(
      path.to.jobDetails(jobId),
      await flash(
        request,
        error(traceability.error, "Failed to load the unit's traceability")
      )
    );
  }
  return traceability.data;
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(traceabilityCorrectionValidator).request(args, {
    params: ["trackedEntityId"]
  });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const { data, params } = input;
  return data.intent === "link"
    ? api.production.linkPartToUnit({
        trackedEntityId: params.trackedEntityId,
        materialId: data.materialId,
        part: data.part,
        quantity: data.quantity,
        reason: data.reason,
        idempotencyKey: data.idempotencyKey
      })
    : api.production.reassignTrackedPart({
        trackedActivityId: data.trackedActivityId,
        trackedEntityId: data.trackedEntityId,
        materialId: data.materialId,
        reason: data.reason
      });
}

export default function UnitTraceabilityRoute() {
  const traceability = useLoaderData<typeof loader>();
  return (
    <UnitTraceability key={traceability.unit.id} traceability={traceability} />
  );
}
