// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow, respond } from "@carbon/api/carbon.server";
import { notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import {
  asHelpCallColor,
  asHelpCallIcon
} from "@carbon/database/help-call-options";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { helpCallReasonValidator } from "~/modules/production/production.models";
import HelpCallReasonForm from "~/modules/production/ui/HelpCallReasons/HelpCallReasonForm";
import { path } from "~/utils/path";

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
  const input = await validator(helpCallReasonValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { helpCallReasonId } = args.params;
  if (!helpCallReasonId) throw notFound("helpCallReasonId not found");
  const { api } = await authorize(args.request);
  const { id: _, ...reason } = input.data;
  const result = await api.production.updateHelpCallReason({
    ...reason,
    helpCallReasonId
  });
  return respond(args.request, result).redirect(path.to.helpCallReasons, {
    message: "Help call reason updated"
  });
}

export default function EditHelpCallReasonRoute() {
  const { helpCallReason } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();

  return (
    <HelpCallReasonForm
      key={helpCallReason.id}
      initialValues={{
        id: helpCallReason.id,
        name: helpCallReason.name,
        action: helpCallReason.action,
        icon: asHelpCallIcon(helpCallReason.icon),
        color: asHelpCallColor(helpCallReason.color),
        notifyGroupIds: helpCallReason.notifyGroupIds ?? [],
        sortOrder: helpCallReason.sortOrder,
        active: helpCallReason.active
      }}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
