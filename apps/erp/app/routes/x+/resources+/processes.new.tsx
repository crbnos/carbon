// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import type { ActionFunctionArgs } from "react-router";
import {
  batchRuleInitialValues,
  processValidator
} from "~/modules/resources/resources.models";
import { ProcessForm } from "~/modules/resources/ui";
import { setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function action(args: ActionFunctionArgs) {
  const input = await validator(processValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.resources.createProcess({
    ...input.data,
    customFields:
      input.formData && setCustomFields(input.formData, { isCreate: true })
  });
  // A taken name stays on the form, as a field error.
  if (result.error?.category === "conflict") {
    return validationError({ fieldErrors: { name: result.error.message } });
  }
  // The modal form reads the result and closes itself.
  if (input.formData?.get("type") === "modal") return result;
  return respond(args.request, result).redirect(path.to.processes, {
    message: "Process created"
  });
}

export default function NewProcessRoute() {
  const dialog = useRouteDialog(path.to.processes);

  const initialValues = {
    name: "",
    processType: "Process" as const,
    defaultStandardFactor: "Minutes/Piece" as const,
    completeAllOnScan: false,
    batchable: false,
    batchType: "Sequential" as const,
    requiresAbility: false,
    abilityPolicy: "Warn" as const,
    ...batchRuleInitialValues(null)
  };

  return (
    <ProcessForm
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
