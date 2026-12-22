// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import { deleteDepreciationRun } from "~/modules/accounting/accounting.service";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Accounting.Depreciation.View
  );

  const { depreciationRunId } = params;
  if (!depreciationRunId) throw notFound("depreciationRunId not found");

  const run = await api.accounting.getDepreciationRun({
    id: depreciationRunId
  });
  if (run.error) {
    throw redirect(
      path.to.depreciationRuns,
      await flash(request, error(run.error, "Failed to get depreciation run"))
    );
  }

  return { run: run.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(
    request,
    Permissions.Accounting.Depreciation.Full
  );

  const { depreciationRunId } = params;
  if (!depreciationRunId) {
    throw redirect(
      path.to.depreciationRuns,
      await flash(request, error(null, "Failed to get depreciation run id"))
    );
  }

  const { error: deleteError } = await deleteDepreciationRun(
    client,
    depreciationRunId
  );
  if (deleteError) {
    throw redirect(
      path.to.depreciationRuns,
      await flash(
        request,
        error(deleteError, "Failed to delete depreciation run")
      )
    );
  }

  throw redirect(
    path.to.depreciationRuns,
    await flash(request, success("Successfully deleted depreciation run"))
  );
}

export default function DeleteDepreciationRunRoute() {
  const { depreciationRunId } = useParams();
  const { run } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.depreciationRun(depreciationRunId!));

  if (!run) return null;
  if (!depreciationRunId) throw new Error("depreciationRunId is not found");

  return (
    <ConfirmDelete
      action={path.to.deleteDepreciationRun(depreciationRunId)}
      name={run.depreciationRunId}
      text={`Are you sure you want to delete ${run.depreciationRunId}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
