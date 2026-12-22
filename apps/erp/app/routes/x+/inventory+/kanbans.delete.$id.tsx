// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Inventory.Kanbans.View);
  const { id } = params;
  if (!id) throw notFound("id not found");

  const kanban = await api.inventory.getKanban({ kanbanId: id });
  if (kanban.error) {
    throw redirect(
      path.to.kanbans,
      await flash(request, error(kanban.error, "Failed to get kanban"))
    );
  }

  return { kanban: kanban.data };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator().request(args, { params: ["id"] });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.inventory.deleteKanban({
    kanbanId: input.params.id
  });
  return respond(args.request, result).redirect(
    `${path.to.kanbans}?${getParams(args.request)}`,
    { message: "Successfully deleted kanban", onError: path.to.kanbans }
  );
}

export default function DeleteKanbanRoute() {
  const { id } = useParams();
  if (!id) throw notFound("id not found");

  const { kanban } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.kanbans);
  const { t } = useLingui();

  if (!id) return null;

  const kanbanName = kanban.name || kanban.itemId;

  return (
    <ConfirmDelete
      action={path.to.deleteKanban(id)}
      name={t`Kanban for ${kanbanName}`}
      text={t`Are you sure you want to delete this kanban card? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
