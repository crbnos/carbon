// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow, respond } from "@carbon/api/carbon.server";
import { notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { useRouteDialog } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, {
    "production.helpCallReasons": "View"
  });
  const { helpCallReasonId } = params;
  if (!helpCallReasonId) throw notFound("helpCallReasonId not found");

  return {
    helpCallReason: dataOrThrow(
      await api.production.getHelpCallReason({ helpCallReasonId })
    )
  };
}

export async function action(args: ActionFunctionArgs) {
  const { helpCallReasonId } = args.params;
  if (!helpCallReasonId) throw notFound("helpCallReasonId not found");
  const { api } = await authorize(args.request);
  const result = await api.production.deleteHelpCallReason({
    helpCallReasonId
  });
  return respond(args.request, result).redirect(
    `${path.to.helpCallReasons}?${getParams(args.request)}`,
    {
      message: "Help call reason deleted",
      onError: `${path.to.helpCallReasons}?${getParams(args.request)}`
    }
  );
}

export default function DeleteHelpCallReasonRoute() {
  const { helpCallReason } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.helpCallReasons);
  const { t } = useLingui();

  return (
    <ConfirmDelete
      action={path.to.deleteHelpCallReason(helpCallReason.id)}
      name={helpCallReason.name}
      text={t`Are you sure you want to delete the help call reason: ${helpCallReason.name}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
