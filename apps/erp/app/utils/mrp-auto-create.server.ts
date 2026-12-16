// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ServiceContext } from "@carbon/api/service-fn.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { inngest } from "@carbon/jobs/inngest";
import { getLogger } from "@carbon/logger";
import { runLocationSchedule } from "@carbon/planning";
import { releaseCheckedJobs } from "~/modules/production/production.server";
import * as service from "~/modules/production/production.service";
import { systemContext } from "~/modules/service-context.server";

const logger = getLogger("erp", "mrp-auto-create");

/**
 * Makes the jobs MRP suggests for the items set to make their own. Runs after
 * each MRP run commits (`carbon/mrp.completed`), one company at a time. Making
 * and releasing are separate steps, so a retry of a release does not make
 * again, and a retry of a make makes nothing new (its suggestions are settled).
 */
export const mrpAutoCreateJobsFunction = inngest.createFunction(
  {
    id: "mrp-auto-create-jobs",
    retries: 2,
    // A burst of MRP runs (item edits, confirmed orders) is one sweep.
    debounce: { key: "event.data.companyId", period: "30s", timeout: "10m" },
    // Two runs of one company must not both make the same suggestion a job.
    concurrency: { limit: 1, key: "event.data.companyId" },
    triggers: { event: "carbon/mrp.completed" }
  },
  async ({ event, step }) => {
    const { companyId, userId } = event.data;

    const locationIds = await step.run("find-locations", async () =>
      service.getAutoCreateLocationIds(
        await autoCreateContext(companyId, userId)
      )
    );

    // A location whose steps fail costs only itself, as in the MRP cron.
    // Locations go one at a time: a release runs a company-wide MRP.
    for (const locationId of locationIds) {
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        const jobIds = await step.run(`make-${locationId}`, () =>
          makeAutoJobs({ companyId, locationId, userId })
        );
        if (jobIds.length > 0) {
          await step.run(`release-${locationId}`, () =>
            releaseAutoJobs({ companyId, locationId, userId, jobIds })
          );
        }
      } catch (error) {
        logger.error("MRP could not make or release jobs at a location", {
          companyId,
          locationId,
          error
        });
      }
    }

    return { locations: locationIds.length };
  }
);

/** Makes the jobs MRP suggests at a location. Returns the jobs to release. */
export async function makeAutoJobs({
  companyId,
  locationId,
  userId
}: {
  companyId: string;
  locationId: string;
  userId: string;
}): Promise<string[]> {
  const ctx = await autoCreateContext(companyId, userId);
  const { releaseJobIds } = await service.createAutoJobs(ctx, { locationId });
  return releaseJobIds;
}

/** The system context for a company, acting for `userId`. */
export async function autoCreateContext(
  companyId: string,
  userId: string
): Promise<ServiceContext> {
  const company = await getCarbonServiceRole()
    .from("company")
    .select("companyGroupId")
    .eq("id", companyId)
    .single();
  if (company.error) throw company.error;
  if (!company.data.companyGroupId) {
    throw new Error(`Company ${companyId} has no company group`);
  }
  return systemContext({
    companyId,
    companyGroupId: company.data.companyGroupId,
    onBehalfOf: userId
  });
}

/**
 * Releases the jobs MRP just made where the release checks pass, then schedules
 * the location. The scheduler is run after the status is saved: it places only
 * released jobs. A failed schedule is logged, not thrown, so the release stands.
 * A failed release throws once what was released is scheduled, so the step is
 * retried, and the retry releases only the jobs still Planned.
 */
export async function releaseAutoJobs({
  companyId,
  locationId,
  userId,
  jobIds
}: {
  companyId: string;
  locationId: string;
  userId: string;
  jobIds: string[];
}): Promise<void> {
  const ctx = await autoCreateContext(companyId, userId);
  const plan = await service.planAutoReleases(ctx, { jobIds });
  if (!plan) return;

  const released = await releaseCheckedJobs(ctx, {
    jobIds: plan.jobIds,
    purchaseOrdersBySupplierId: plan.purchaseOrdersBySupplierId,
    source: "mrp"
  });
  if (released.isOk() && released.value.releasedJobIds.length > 0) {
    try {
      await runLocationSchedule({
        db: ctx.asSystem.pg,
        client: ctx.asSystem.supabase,
        locationId,
        companyId,
        userId
      });
    } catch (error) {
      logger.error("Failed to schedule MRP-made jobs", {
        companyId,
        locationId,
        error
      });
    }
  }

  const failure = released.isErr() ? released.error : released.value.failure;
  if (failure) {
    throw new Error(`Failed to release MRP-made jobs: ${failure.message}`);
  }
}
