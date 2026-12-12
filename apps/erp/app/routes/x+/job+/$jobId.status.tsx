// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { path } from "~/utils/path";

// The job header's status buttons. Release, Complete and Cancel have their own
// routes; Cancelled stays here for older callers.
const statusForm = z.object({
  status: z.enum([
    "Planned",
    "Paused",
    "Ready",
    "Draft",
    "In Progress",
    "Closed",
    "Cancelled"
  ]),
  // Pause only: the person pausing confirmed the running timers it stops.
  stopRunningTimers: z.literal("true").optional()
});

export async function action(args: ActionFunctionArgs) {
  const input = await validator(statusForm).request(args, {
    params: ["jobId"]
  });
  if ("invalid" in input) return input.invalid;
  const { jobId } = input.params;
  const { api } = await authorize(args.request);

  switch (input.data.status) {
    case "Planned": {
      const result = await api.production.planDraftJob({ jobId });
      if (result.error) return result;
      return respond(args.request, result).redirect(
        path.to.jobMaterials(jobId),
        { message: "Job marked as planned" }
      );
    }
    case "Paused": {
      // A pause stops the job's running timers: list them first, so the
      // person pausing sees whose work stops, then pause on confirm.
      const stopRunningTimers = input.data.stopRunningTimers === "true";
      if (!stopRunningTimers) {
        const timers = await api.production.getJobRunningTimers({ jobId });
        if (timers.error) return timers;
        if (timers.data.length > 0) return { runningTimers: timers.data };
      }
      return api.production.pauseJob({ jobId, stopRunningTimers });
    }
    case "Ready":
      return api.production.resumeJob({ jobId });
    case "Draft":
    case "In Progress":
      return api.production.reopenJob({ jobId });
    case "Closed":
      return api.production.closeJob({ jobId });
    case "Cancelled":
      return api.production.cancelJob({ jobId });
  }
}
