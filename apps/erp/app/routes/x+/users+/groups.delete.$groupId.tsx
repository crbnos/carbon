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
import { deleteGroup } from "~/modules/users/users.service";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Users.Groups.View);

  const { groupId } = params;
  if (!groupId) throw notFound("groupId not found");

  const group = await api.users.getGroup({ groupId });
  if (group.error) {
    throw redirect(
      path.to.groups,
      await flash(request, error(group.error, "Failed to get group"))
    );
  }

  return { group: group.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(request, Permissions.Users.Groups.Full);

  const { groupId } = params;
  if (!groupId) {
    throw redirect(
      path.to.groups,
      await flash(request, error(null, "Failed to get an group id"))
    );
  }

  const { error: deleteGroupError } = await deleteGroup(client, groupId);
  if (deleteGroupError) {
    throw redirect(
      path.to.groups,
      await flash(request, error(deleteGroupError, "Failed to delete group"))
    );
  }

  throw redirect(
    path.to.groups,
    await flash(request, success("Successfully deleted group"))
  );
}

export default function DeleteEmployeeTypeRoute() {
  const { groupId } = useParams();
  const { group } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.groups);
  const { t } = useLingui();

  if (!group) return null;
  if (!groupId) throw new Error("groupId not found");

  return (
    <ConfirmDelete
      action={path.to.deleteGroup(groupId)}
      name={group.name}
      text={t`Are you sure you want to delete the group: ${group.name}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
