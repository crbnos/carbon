// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import { deleteChangeNoticeRequiredAction } from "~/modules/items/items.service";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Parts.ChangeNoticeActions.View
  );
  const { id } = params;
  if (!id) throw notFound("id not found");

  const requiredAction = await api.items.getChangeNoticeRequiredAction({ id });
  if (requiredAction.error) {
    throw redirect(
      `${path.to.changeNoticeRequiredActions}?${getParams(request)}`,
      await flash(
        request,
        error(requiredAction.error, "Failed to get change notice action")
      )
    );
  }

  return { requiredAction: requiredAction.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Parts.ChangeNoticeActions.Full
  );

  const { id } = params;
  if (!id) {
    throw redirect(
      `${path.to.changeNoticeRequiredActions}?${getParams(request)}`,
      await flash(
        request,
        error(null, "Failed to get a change notice action id")
      )
    );
  }

  const { error: deleteError } = await deleteChangeNoticeRequiredAction(
    client,
    id,
    companyId
  );
  if (deleteError) {
    throw redirect(
      `${path.to.changeNoticeRequiredActions}?${getParams(request)}`,
      await flash(
        request,
        error(deleteError, "Failed to delete change notice action")
      )
    );
  }

  throw redirect(
    `${path.to.changeNoticeRequiredActions}?${getParams(request)}`,
    await flash(request, success("Successfully deleted change notice action"))
  );
}

export default function DeleteChangeNoticeRequiredActionRoute() {
  const { id } = useParams();
  const { requiredAction } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.changeNoticeRequiredActions);
  const { t } = useLingui();

  if (!requiredAction) return null;
  if (!id) throw notFound("id not found");

  return (
    <ConfirmDelete
      action={path.to.deleteChangeNoticeRequiredAction(id)}
      name={requiredAction.name}
      text={t`Are you sure you want to delete the change notice action: ${requiredAction.name}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
