// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Mount NC sweep. Every minute it fires one `carbon/mount-nc-sync` per
 * company whose Mount integration is active with "Send NCs to Mount" on and
 * set up. A company without the switch costs one row read, nothing else.
 */
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { MOUNT_INTEGRATION_ID, readMountNcConfig } from "@carbon/ee/mount";
import { inngest } from "../../client";

export const mountNcSweepFunction = inngest.createFunction(
  { id: "mount-nc-sweep", retries: 1, triggers: { cron: "* * * * *" } },
  async ({ step }) => {
    const companyIds = await step.run("find-mount-nc-targets", async () => {
      const { data, error } = await getCarbonServiceRole()
        .from("companyIntegration")
        .select("companyId, metadata")
        .eq("id", MOUNT_INTEGRATION_ID)
        .eq("active", true);
      if (error) {
        throw new Error(`Failed to list Mount integrations: ${error.message}`);
      }
      return (data ?? [])
        .filter(
          (row) =>
            readMountNcConfig((row.metadata ?? {}) as Record<string, unknown>)
              .enabled
        )
        .map((row) => row.companyId);
    });

    if (companyIds.length === 0) return { targets: 0 };

    await step.sendEvent(
      "dispatch-mount-nc-sync",
      companyIds.map((companyId) => ({
        name: "carbon/mount-nc-sync" as const,
        data: { companyId }
      }))
    );
    return { targets: companyIds.length };
  }
);
