// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import {
  markedToConfirm,
  mustConfirmScan
} from "@carbon/auth/middleware/security.server";
import type { Database } from "@carbon/database";
import { redirect, redirectExternal } from "@carbon/utils/redirect";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { getKanban } from "~/modules/inventory/inventory.service";
import { getActiveJobOperationByJobId } from "~/modules/production/production.service";
import { path } from "~/utils/path";

async function handleKanbanStart({
  client,
  companyId,
  id
}: {
  client: SupabaseClient<Database>;
  companyId: string;
  id: string;
}): Promise<
  | { data: string; kanbanId: string | null; error: null }
  | { data: null; error: string }
> {
  const kanban = await getKanban(client, id, companyId);
  if (kanban.error) {
    return {
      data: null,
      error: "Kanban not found"
    };
  }

  if (!kanban.data?.jobId) {
    return {
      data: null,
      error: "No job found for kanban"
    };
  }

  const operation = await getActiveJobOperationByJobId(
    client,
    kanban.data.jobId!,
    companyId
  );

  if (!operation) {
    return {
      data: path.to.job(kanban.data.jobId!),
      kanbanId: kanban.data.kanbanId,
      error: null
    };
  }

  let setupTime = operation.setupTime;
  let laborTime = operation.laborTime;
  let machineTime = operation.machineTime;
  let type: "Setup" | "Labor" | "Machine" = "Labor";
  if (machineTime && !laborTime) {
    type = "Machine";
  }
  if (setupTime) {
    type = "Setup";
  }

  return {
    data: path.to.external.mesJobOperationStart(operation.id, type),
    kanbanId: kanban.data.kanbanId,
    error: null
  };
}

export async function loader({ request, params }: LoaderFunctionArgs) {
  // Before `authorize`, so a sign-in returns to the mark. The hop to the MES
  // is same-site, so the MES asks only when the link it gets is marked.
  const confirm = mustConfirmScan(request);
  const { client, companyId } = await authorize(request, {});

  const { id } = params;
  if (!id) throw notFound("id not found");

  const result = await handleKanbanStart({ client, companyId, id });
  if (result.error !== null) return { error: result.error };

  // The job's page only reads; the MES start link writes.
  throw result.data.startsWith("/")
    ? redirect(result.data)
    : redirectExternal(
        // The MES confirm names the card (`scannedKanbanId`).
        confirm
          ? markedToConfirm(result.data, { kanban: result.kanbanId })
          : result.data
      );
}

export default function KanbanStartRoute() {
  const { error } = useLoaderData<typeof loader>();

  return (
    <div className="flex h-screen w-screen items-center justify-center">
      {error}
    </div>
  );
}
