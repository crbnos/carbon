// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { useRouteDialog } from "@carbon/react";
import { getDatabaseErrorMessage } from "@carbon/utils/errors";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import { deleteScrapReason } from "~/modules/production/production.service";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Production.ScrapReasons.View
  );
  const { scrapReasonId } = params;
  if (!scrapReasonId) throw notFound("scrapReasonId not found");

  const scrapReason = await api.production.getScrapReason({ scrapReasonId });
  if (scrapReason.error) {
    throw redirect(
      `${path.to.customerStatuses}?${getParams(request)}`,
      await flash(
        request,
        error(scrapReason.error, "Failed to get scrap reason")
      )
    );
  }

  return { scrapReason: scrapReason.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(
    request,
    Permissions.Production.ScrapReasons.Full
  );

  const { scrapReasonId } = params;
  if (!scrapReasonId) {
    throw redirect(
      `${path.to.scrapReasons}?${getParams(request)}`,
      await flash(request, error(null, "Failed to get an scrap reason id"))
    );
  }

  const { error: deleteScrapReasonError } = await deleteScrapReason(
    client,
    scrapReasonId
  );
  if (deleteScrapReasonError) {
    const errorMessage = getDatabaseErrorMessage(
      deleteScrapReasonError,
      "Failed to delete scrap reason",
      { referenced: "Scrap reason is used elsewhere, cannot delete" }
    );

    throw redirect(
      `${path.to.scrapReasons}?${getParams(request)}`,
      await flash(request, error(deleteScrapReasonError, errorMessage))
    );
  }

  throw redirect(
    `${path.to.scrapReasons}?${getParams(request)}`,
    await flash(request, success("Successfully deleted scrap reason"))
  );
}

export default function DeleteScrapReasonRoute() {
  const { scrapReasonId } = useParams();
  const { scrapReason } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.scrapReasons);
  const { t } = useLingui();

  if (!scrapReason) return null;
  if (!scrapReasonId) throw notFound("scrapReasonId not found");

  return (
    <ConfirmDelete
      action={path.to.deleteScrapReason(scrapReasonId)}
      name={scrapReason.name}
      text={t`Are you sure you want to delete the scrap reason: ${scrapReason.name}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
