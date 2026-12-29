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
import { deleteItemSerialSequence } from "~/modules/settings/settings.service";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Settings.SerialNumbers.View
  );

  const { id } = params;
  if (!id) throw notFound("id not found");

  const itemSerialSequence = await api.settings.getItemSerialSequence({ id });
  if (itemSerialSequence.error) {
    throw redirect(
      path.to.serialNumberSequences,
      await flash(
        request,
        error(itemSerialSequence.error, "Failed to load serial number")
      )
    );
  }

  return { itemSerialSequence: itemSerialSequence.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Settings.SerialNumbers.Full
  );

  const { id } = params;
  if (!id) throw notFound("id not found");

  const { error: deleteError } = await deleteItemSerialSequence(
    client,
    id,
    companyId
  );
  if (deleteError) {
    throw redirect(
      `${path.to.serialNumberSequences}?${getParams(request)}`,
      await flash(request, error(deleteError, "Failed to delete serial number"))
    );
  }

  throw redirect(
    `${path.to.serialNumberSequences}?${getParams(request)}`,
    await flash(request, success("Deleted serial number"))
  );
}

export default function DeleteSerialNumberRoute() {
  const { itemSerialSequence } = useLoaderData<typeof loader>();

  const { id } = useParams();
  if (!id) throw new Error("Could not find id");

  const dialog = useRouteDialog();
  const { t } = useLingui();
  const onCancel = dialog.close;

  const itemLabel = itemSerialSequence.itemReadableId ?? t`this item`;

  return (
    <ConfirmDelete
      action={path.to.deleteSerialNumberSequence(id)}
      name={itemLabel}
      text={t`Are you sure you want to delete the serial number sequence for ${itemLabel}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={onCancel}
    />
  );
}
