// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import type { BatchRules } from "@carbon/utils/batch-compatibility";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import {
  batchRuleInitialValues,
  processValidator
} from "~/modules/resources/resources.models";
import { ProcessForm } from "~/modules/resources/ui";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Resources.Processes.View
  );

  const { processId } = params;
  if (!processId) throw notFound("processId was not found");

  const process = await api.resources.getProcess({ processId });

  if (process.error) {
    throw redirect(
      path.to.processes,
      await flash(request, error(process.error, "Failed to get process"))
    );
  }

  return {
    process: process.data
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(processValidator).request(args, {
    params: ["processId"]
  });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.resources.updateProcess({
    ...input.data,
    id: input.params.processId,
    customFields: input.formData && setCustomFields(input.formData)
  });
  // A taken name stays on the form, as a field error.
  if (result.error?.category === "conflict") {
    return validationError({ fieldErrors: { name: result.error.message } });
  }
  // The modal form reads the result and closes itself.
  if (input.formData?.get("type") === "modal") return result;
  return respond(args.request, result).redirect(path.to.processes);
}

export default function ProcessRoute() {
  const { process } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();
  const onClose = dialog.close;

  const initialValues = {
    id: process.id!,
    name: process.name!,
    processType: process.processType ?? "Process",
    defaultStandardFactor: process.defaultStandardFactor ?? "Minutes/Piece",
    workCenters: process.workCenters ?? [],
    // @ts-expect-error
    suppliers: (process.suppliers ?? []).map((s) => s.id) ?? [],
    ...getCustomFields(process.customFields),
    completeAllOnScan: process.completeAllOnScan ?? false,
    batchable: process.batchable ?? false,
    batchType: process.batchType ?? ("Sequential" as const),
    requiresAbility: process.requiresAbility ?? false,
    abilityPolicy: process.abilityPolicy ?? "Warn",
    ...batchRuleInitialValues(process.batchRules as BatchRules | null)
  };

  return (
    <ProcessForm
      initialValues={initialValues}
      open={dialog.open}
      onClose={onClose}
    />
  );
}
