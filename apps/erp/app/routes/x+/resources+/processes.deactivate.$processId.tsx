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
import { Confirm } from "~/components/Modals";
import { processDeactivate } from "~/modules/resources/resources.service";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Resources.Processes.View
  );

  const { processId } = params;
  if (!processId) throw notFound("processId not found");

  const process = await api.resources.getProcess({ processId });
  if (process.error) {
    throw redirect(
      path.to.processes,
      await flash(request, error(process.error, "Failed to get process"))
    );
  }

  return {
    process: process.data
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(
    request,
    Permissions.Resources.Processes.Full
  );

  const { processId } = params;
  if (!processId) {
    throw redirect(
      path.to.processes,
      await flash(request, error(null, "Failed to get process id"))
    );
  }

  const { error: processDeactivateError } = await processDeactivate(
    client,
    processId
  );
  if (processDeactivateError) {
    throw redirect(
      path.to.processes,
      await flash(
        request,
        error(processDeactivateError, "Failed to deactivate process")
      )
    );
  }

  throw redirect(
    path.to.processes,
    await flash(request, success("Successfully deactivated process"))
  );
}

export default function DeactivateProcessRoute() {
  const { processId } = useParams();
  const { process } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.processes);
  const { t } = useLingui();

  if (!process) return null;
  if (!processId) throw new Error("processId is not found");

  const name = process.name;
  return (
    <Confirm
      action={path.to.processDeactivate(processId)}
      title={t`Deactivate ${name}`}
      text={t`Are you sure you want to deactivate the process: ${name}? It will no longer appear in dropdowns.`}
      confirmText={t`Deactivate`}
      isOpen={dialog.open}
      onCancel={dialog.close}
      onSubmit={dialog.close}
    />
  );
}
