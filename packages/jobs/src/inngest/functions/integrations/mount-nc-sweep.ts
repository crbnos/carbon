// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Mount NC sweep. Every minute it fires one `carbon/mount-nc-sync` per
 * company whose Mount integration is active with "Send NCs to Mount" on and
 * set up, and forgets when the loop went on for companies that turned it
 * off. A company without the switch costs one row read, nothing else.
 */
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { MOUNT_INTEGRATION_ID, planMountNcSweep } from "@carbon/ee/mount";
import { forgetMountNcStart } from "@carbon/ee/mount.server";
import { inngest } from "../../client";

export const mountNcSweepFunction = inngest.createFunction(
  { id: "mount-nc-sweep", retries: 1, triggers: { cron: "* * * * *" } },
  async ({ step }) => {
    const plan = await step.run("find-mount-nc-targets", async () => {
      const { data, error } = await getCarbonServiceRole()
        .from("companyIntegration")
        .select("companyId, active, metadata")
        .eq("id", MOUNT_INTEGRATION_ID);
      if (error) {
        throw new Error(`Failed to list Mount integrations: ${error.message}`);
      }
      return planMountNcSweep(data ?? []);
    });

    if (plan.forgetStart.length > 0) {
      await step.run("forget-mount-nc-start", async () => {
        const serviceRole = getCarbonServiceRole();
        for (const companyId of plan.forgetStart) {
          await forgetMountNcStart(serviceRole, companyId);
        }
        return plan.forgetStart.length;
      });
    }

    if (plan.run.length === 0) return { targets: 0 };

    await step.sendEvent(
      "dispatch-mount-nc-sync",
      plan.run.map((companyId) => ({
        name: "carbon/mount-nc-sync" as const,
        data: { companyId }
      }))
    );
    return { targets: plan.run.length };
  }
);
