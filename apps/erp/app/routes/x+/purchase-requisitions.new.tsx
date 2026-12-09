// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { useUser } from "~/hooks";
import { purchaseRequisitionValidator } from "~/modules/purchasing/purchasing.models";
import PurchaseRequisitionForm from "~/modules/purchasing/ui/PurchaseRequisitions/PurchaseRequisitionForm";
import { path } from "~/utils/path";

/**
 * The requisition form. A part's or job's "Request purchase" links here with
 * `itemId`, and `jobId`, `job` (its readable id, shown only) and `locationId`.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request);
  const params = new URL(request.url).searchParams;
  return {
    itemId: params.get("itemId") ?? "",
    jobId: params.get("jobId") ?? undefined,
    jobReadableId: params.get("job"),
    locationId: params.get("locationId")
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(purchaseRequisitionValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.purchasing.createPurchaseRequisition(input.data);
  return respond(args.request, result).redirect(
    path.to.myPurchaseRequisitions,
    {
      message: "Requisition sent to purchasing"
    }
  );
}

export default function NewPurchaseRequisitionRoute() {
  const { itemId, jobId, jobReadableId, locationId } =
    useLoaderData<typeof loader>();
  const { defaults } = useUser();
  const dialog = useRouteDialog();

  return (
    <PurchaseRequisitionForm
      initialValues={{
        itemId,
        jobId,
        locationId: locationId ?? defaults?.locationId ?? "",
        quantity: 1,
        neededBy: ""
      }}
      jobReadableId={jobReadableId}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
