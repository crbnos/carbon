// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Mount push on change. Changes to one company's customers, suppliers or
 * parts arrive here from the MOUNT_PUBLISH event handler and collapse into
 * one push of that entity type: a minute after the last change, or every
 * five minutes while changes keep coming.
 *
 * The key holds the entity type because a debounced run keeps only the last
 * event: keyed by company alone, a part change would drop the customer change
 * before it. The push itself is the existing `mount-publish` run with trigger
 * `change`, so it shares the per-company step with the record push and the
 * NC loop, and pushes only records Mount is missing or holds stale.
 */
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import {
  MOUNT_CHANGE_MAX_WAITS,
  MOUNT_CHANGE_WAIT,
  MOUNT_ENTITY_TYPES,
  mountChangePushGate,
  parseMountPublishRecords
} from "@carbon/ee/mount";
import {
  createMountPublishSource,
  getMountIntegration
} from "@carbon/ee/mount.server";
import { datetime } from "@carbon/utils/datetime";
import z from "zod";
import { getJobDatabaseClient } from "../../../db";
import { inngest } from "../../client";

const MountPublishChangedSchema = z.object({
  companyId: z.string(),
  entityType: z.enum(MOUNT_ENTITY_TYPES)
});

export const mountPublishChangedFunction = inngest.createFunction(
  {
    id: "mount-publish-changed",
    retries: 2,
    debounce: {
      key: 'event.data.companyId + ":" + event.data.entityType',
      period: "60s",
      timeout: "5m"
    },
    triggers: { event: "carbon/mount-publish.changed" }
  },
  async ({ event, step }) => {
    const { companyId, entityType } = MountPublishChangedSchema.parse(
      event.data
    );

    // A push of this entity type already running picks up the change in a
    // later batch or leaves it stale for this one; two runs at once would
    // overwrite each other's record on the integration page.
    for (let waits = 0; waits <= MOUNT_CHANGE_MAX_WAITS; waits++) {
      const gate = await step.run(`check-${waits}`, async () => {
        const integration = await getMountIntegration(
          getCarbonServiceRole(),
          companyId
        );
        if (integration.error) {
          throw new Error(
            `Failed to read Mount integration: ${integration.error.message}`
          );
        }
        const row = integration.data?.[0];
        return mountChangePushGate({
          active: Boolean(row?.active),
          metadata: row?.metadata,
          entityType,
          record: parseMountPublishRecords(row?.metadata)[entityType],
          now: datetime.timestamp(),
          waits
        });
      });

      if (gate === "off") return { skipped: "off" as const };
      if (gate === "go") break;
      await step.sleep(`wait-${waits}`, MOUNT_CHANGE_WAIT);
    }

    // Only a change to a field Mount receives gets here, but a run that
    // started meanwhile may have pushed it already.
    const stale = await step.run("find-stale", async () => {
      const records = await createMountPublishSource(
        getJobDatabaseClient(),
        companyId
      ).listStale(entityType, 1);
      return records.length > 0;
    });
    if (!stale) return { skipped: "nothing-stale" as const };

    await step.sendEvent("publish", {
      name: "carbon/mount-publish",
      data: { companyId, entityTypes: [entityType], trigger: "change" }
    });

    return { published: entityType };
  }
);
