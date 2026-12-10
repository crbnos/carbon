// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { helpCallReasonValidator } from "~/modules/production/production.models";
import HelpCallReasonForm from "~/modules/production/ui/HelpCallReasons/HelpCallReasonForm";
import { path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, { "production.helpCallReasons": "Create" });
  return null;
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(helpCallReasonValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const { id: _, ...reason } = input.data;
  const result = await api.production.createHelpCallReason(reason);
  return respond(args.request, result).redirect(path.to.helpCallReasons, {
    message: "Help call reason created"
  });
}

export default function NewHelpCallReasonRoute() {
  const dialog = useRouteDialog();
  return (
    <HelpCallReasonForm
      initialValues={{
        name: "",
        action: "Call",
        notifyGroupIds: [],
        sortOrder: 0,
        active: true
      }}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
