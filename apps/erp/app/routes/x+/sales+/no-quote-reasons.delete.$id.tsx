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
import { deleteNoQuoteReason } from "~/modules/sales/sales.service";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Sales.NoQuoteReasons.View
  );
  const { id } = params;
  if (!id) throw notFound("id not found");

  const noQuoteReason = await api.sales.getNoQuoteReason({
    noQuoteReasonId: id
  });
  if (noQuoteReason.error) {
    throw redirect(
      `${path.to.customerStatuses}?${getParams(request)}`,
      await flash(
        request,
        error(noQuoteReason.error, "Failed to get no quote reason")
      )
    );
  }

  return { noQuoteReason: noQuoteReason.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(
    request,
    Permissions.Sales.NoQuoteReasons.Full
  );

  const { id } = params;
  if (!id) {
    throw redirect(
      `${path.to.noQuoteReasons}?${getParams(request)}`,
      await flash(request, error(null, "Failed to get an no quote reason id"))
    );
  }

  const { error: deleteNoQuoteReasonError } = await deleteNoQuoteReason(
    client,
    id
  );
  if (deleteNoQuoteReasonError) {
    const errorMessage = getDatabaseErrorMessage(
      deleteNoQuoteReasonError,
      "Failed to delete noQuote reason",
      { referenced: "No quote reason is used elsewhere, cannot delete" }
    );

    throw redirect(
      `${path.to.noQuoteReasons}?${getParams(request)}`,
      await flash(request, error(deleteNoQuoteReasonError, errorMessage))
    );
  }

  throw redirect(
    `${path.to.noQuoteReasons}?${getParams(request)}`,
    await flash(request, success("Successfully deleted noQuote reason"))
  );
}

export default function DeleteNoQuoteReasonRoute() {
  const { t } = useLingui();
  const { id } = useParams();
  const { noQuoteReason } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.noQuoteReasons);

  if (!noQuoteReason) return null;
  if (!id) throw notFound("id not found");

  return (
    <ConfirmDelete
      action={path.to.deleteNoQuoteReason(id)}
      name={noQuoteReason.name}
      text={t`Are you sure you want to delete the no quote reason: ${noQuoteReason.name}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
