// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import type { ActionFunctionArgs } from "react-router";
import { useUser } from "~/hooks";
import {
  withoutOperatingHours,
  workCenterFormValidator
} from "~/modules/resources/resources.models";
import { WorkCenterForm } from "~/modules/resources/ui";
import { setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function action(args: ActionFunctionArgs) {
  const input = await validator(workCenterFormValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.resources.createWorkCenter({
    ...withoutOperatingHours(input.data),
    customFields:
      input.formData && setCustomFields(input.formData, { isCreate: true })
  });
  // The modal form reads the result and closes itself.
  if (input.formData?.get("type") === "modal") return result;
  return respond(args.request, result).redirect(path.to.workCenters);
}

export default function NewWorkCenterRoute() {
  const dialog = useRouteDialog(path.to.workCenters);
  const { defaults } = useUser();

  const initialValues = {
    alwaysOn: false,
    oneJobAtATime: false,
    defaultStandardFactor: "Minutes/Piece" as "Minutes/Piece",
    departmentId: undefined as string | undefined,
    description: "",
    laborRate: 0,
    locationId: defaults?.locationId ?? "",
    machineRate: 0,
    name: "",
    overheadRate: 0,
    processes: [],
    shifts: [],
    batchCapacity: undefined as number | undefined,
    minimumBatchQuantity: undefined as number | undefined
  };

  return (
    <WorkCenterForm
      open={dialog.open}
      onClose={dialog.close}
      initialValues={initialValues}
    />
  );
}
