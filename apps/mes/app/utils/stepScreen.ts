// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Handle, operationMaintenanceRealtime } from "#/utils/handle";
import { path } from "#/utils/path";

/** A job-scoped subscription, or none until the loader has read the job. */
const byJob = ({ data }: { data: any }) =>
  data?.job?.id ? `jobId=eq.${data.job.id}` : false;

/**
 * The route handle of the step-by-step screen, shared by the assembly and
 * guided routes: the ERP link and the realtime tables `loadStepScreen` reads.
 */
export const stepScreenHandle: Handle = {
  erpLink: ({ data }) =>
    data?.job?.id ? path.to.jobDetail(data.job.id) : undefined,
  realtime: [
    // As on the operation view: the job, its operations (the one before this
    // one gates it), materials and pick-list lines, and this operation's
    // steps. Steps removed in the ERP send a Process operation back to the
    // operation view.
    {
      table: "job",
      filter: ({ data }) => (data?.job?.id ? `id=eq.${data.job.id}` : false)
    },
    { table: "jobOperation", filter: byJob },
    { table: "jobMaterial", filter: byJob },
    { table: "jobOperationStep", column: "operationId", param: "operationId" },
    { table: "pickingListLine", filter: byJob },
    {
      // Stock of this operation's parts placed in, or taken from, a bin while
      // it is open: each part shows where it is now.
      table: "itemLedger",
      filter: ({ data }) => {
        const itemIds = [
          ...new Set(
            (data?.materials?.materials ?? [])
              .map((material: { itemId?: string | null }) => material.itemId)
              .filter((id: string | null | undefined): id is string => !!id)
          )
        ];
        return itemIds.length ? `itemId=in.(${itemIds.join(",")})` : false;
      }
    },
    operationMaintenanceRealtime
  ]
};
