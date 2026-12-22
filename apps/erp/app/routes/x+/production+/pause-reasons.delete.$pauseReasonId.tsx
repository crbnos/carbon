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
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Production.PauseReasons.View
  );
  const { pauseReasonId } = params;
  if (!pauseReasonId) throw notFound("pauseReasonId not found");

  const pauseReason = await api.production.getPauseReason({ pauseReasonId });
  if (pauseReason.error) {
    throw redirect(
      `${path.to.pauseReasons}?${getParams(request)}`,
      await flash(
        request,
        error(pauseReason.error, "Failed to get pause reason")
      )
    );
  }

  return { pauseReason: pauseReason.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Production.PauseReasons.Full
  );

  const { pauseReasonId } = params;
  if (!pauseReasonId) {
    throw redirect(
      `${path.to.pauseReasons}?${getParams(request)}`,
      await flash(request, error(null, "Failed to get a pause reason id"))
    );
  }

  const { error: deletePauseReasonError } =
    await api.production.deletePauseReason({ pauseReasonId });
  if (deletePauseReasonError) {
    // A refusal carries its own copy: the mapped foreign-key message.
    const errorMessage = deletePauseReasonError.message;

    throw redirect(
      `${path.to.pauseReasons}?${getParams(request)}`,
      await flash(request, error(deletePauseReasonError, errorMessage))
    );
  }

  throw redirect(
    `${path.to.pauseReasons}?${getParams(request)}`,
    await flash(request, success("Successfully deleted pause reason"))
  );
}

export default function DeletePauseReasonRoute() {
  const { pauseReasonId } = useParams();
  const { pauseReason } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.pauseReasons);
  const { t } = useLingui();

  if (!pauseReason) return null;
  if (!pauseReasonId) throw notFound("pauseReasonId not found");

  return (
    <ConfirmDelete
      action={path.to.deletePauseReason(pauseReasonId)}
      name={pauseReason.name}
      text={t`Are you sure you want to delete the pause reason: ${pauseReason.name}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
