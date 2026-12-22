// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { inventoryCountValidator } from "~/modules/inventory/inventory.models";
import { InventoryCountForm } from "~/modules/inventory/ui";
import { path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Inventory.InventoryCount.Create);
  return null;
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(inventoryCountValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { id: _id, ...count } = input.data;
  const { api } = await authorize(args.request);
  const result = await api.inventory.createInventoryCount(count);
  // An error is toasted by the form's fetcher.
  if (!result.data) return result;
  return respond(args.request, result).redirect(
    path.to.inventoryCount(result.data.id),
    { message: "Inventory count created" }
  );
}

export default function NewInventoryCountRoute() {
  const dialog = useRouteDialog();

  return (
    <InventoryCountForm
      initialValues={{ locationId: "", isBlind: false }}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
