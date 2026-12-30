// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The MRP run drawer's loader, shared by Production's and Purchasing's MRP
// Runs: each route checks its own page, then reads the run here.

import { error, notFound } from "@carbon/auth";
import type { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { redirect } from "@carbon/utils/redirect";

/**
 * One run with everything it changed, or back to `listPath` with a message.
 * Production and Purchasing each open it from their own MRP Runs list.
 */
export async function loadPlanningRun(
  request: Request,
  api: Awaited<ReturnType<typeof authorize>>["api"],
  runId: string | undefined,
  listPath: string
) {
  if (!runId) throw notFound("runId not found");

  const [run, changes, actionChanges] = await Promise.all([
    api.production.getPlanningRun({ planningRunId: runId }),
    api.production.getPlanningRunChanges({ planningRunId: runId }),
    api.production.getPlanningRunActionChanges({ planningRunId: runId })
  ]);
  if (run.error || !run.data) {
    throw redirect(
      listPath,
      await flash(request, error(run.error, "Failed to get the MRP run"))
    );
  }
  // a run without its changes would read as "changed nothing"
  if (changes.error || actionChanges.error) {
    throw redirect(
      listPath,
      await flash(
        request,
        error(
          changes.error ?? actionChanges.error,
          "Failed to get the MRP run's changes"
        )
      )
    );
  }

  return {
    run: run.data,
    changes: changes.data ?? [],
    actionChanges: actionChanges.data ?? []
  };
}
