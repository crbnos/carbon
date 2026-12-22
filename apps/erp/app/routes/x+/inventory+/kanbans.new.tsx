// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useSearchParams } from "react-router";
import { useUser } from "~/hooks";
import { kanbanValidator } from "~/modules/inventory/inventory.models";
import { KanbanForm } from "~/modules/inventory/ui";
import { getParams, path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Inventory.Kanbans.Create);

  return null;
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(kanbanValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { id: _, ...kanban } = input.data;
  const { api } = await authorize(args.request);
  const result = await api.inventory.createKanban(kanban);
  const { pathname, search } = new URL(args.request.url);
  return respond(args.request, result).redirect(
    `${path.to.kanbans}?${getParams(args.request)}`,
    { message: "Kanban created", onError: `${pathname}${search}` }
  );
}

export default function NewKanbanRoute() {
  const dialog = useRouteDialog();
  const [searchParams] = useSearchParams();
  const { defaults } = useUser();
  const locationId =
    (searchParams.get("location") || defaults.locationId) ?? "";

  const initialValues = {
    itemId: "",
    quantity: 1,
    replenishmentSystem: "Buy" as const,
    locationId,
    conversionFactor: 1,
    autoRelease: false,
    autoStartJob: false,
    completedBarcodeOverride: ""
  };

  return (
    <KanbanForm
      initialValues={initialValues}
      locationId={locationId}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
