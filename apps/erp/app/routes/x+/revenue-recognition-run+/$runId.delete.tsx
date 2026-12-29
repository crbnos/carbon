// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import {
  RUN_PAGES,
  runPage
} from "~/modules/accounting/ui/RevenueRecognition/runPages";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.some(
      Permissions.Accounting.RevenueRecognition.View,
      Permissions.Accounting.Leases.View
    )
  );

  const { runId } = params;
  if (!runId) throw notFound("runId not found");

  const run = await api.accounting.getRevenueRecognitionRun({ id: runId });
  if (run.error) {
    throw redirect(
      path.to.revenueRecognitionRuns,
      await flash(
        request,
        error(run.error, "Failed to get revenue recognition run")
      )
    );
  }
  // The run's type picks its page.
  await authorize(request, { [runPage(run.data.type)]: "View" });

  return { run: run.data };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator().request(args, { params: ["runId"] });
  if ("invalid" in input) return input.invalid;
  const { runId } = input.params;
  const { api } = await authorize(args.request);
  const result = await api.accounting.deleteRevenueRecognitionRun({ runId });
  // Back to the list of the run's own type.
  return respond(args.request, result).redirect(
    result.data
      ? RUN_PAGES[result.data.type].listPath
      : path.to.revenueRecognitionRun(runId),
    { message: "Successfully deleted the run" }
  );
}

export default function DeleteRevenueRecognitionRunRoute() {
  const { runId } = useParams();
  const { run } = useLoaderData<typeof loader>();
  const { t } = useLingui();
  const dialog = useRouteDialog(path.to.revenueRecognitionRun(runId!));

  if (!run) return null;
  if (!runId) throw new Error("runId is not found");

  return (
    <ConfirmDelete
      action={path.to.deleteRevenueRecognitionRun(runId)}
      name={run.runId}
      text={t`Are you sure you want to delete ${run.runId}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
