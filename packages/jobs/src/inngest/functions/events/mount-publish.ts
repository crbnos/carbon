// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { EventSchema } from "@carbon/database/event";
import { type MountEntityType, mountChangeEntityType } from "@carbon/ee/mount";
import { z } from "zod";
import { inngest } from "../../client";

const MountPublishPayloadSchema = z.object({
  records: z.array(
    z.object({
      event: EventSchema,
      companyId: z.string()
    })
  )
});

/**
 * The pushes a batch of queued changes asks for: one per company and entity
 * type, and none for changes Mount gets nothing new from.
 */
export function mountChangesToPush(
  records: z.infer<typeof MountPublishPayloadSchema>["records"]
): Array<{ companyId: string; entityType: MountEntityType }> {
  const changes = new Map<
    string,
    { companyId: string; entityType: MountEntityType }
  >();
  for (const record of records) {
    const entityType = mountChangeEntityType(record.event);
    if (!entityType) continue;
    changes.set(`${record.companyId}:${entityType}`, {
      companyId: record.companyId,
      entityType
    });
  }
  return [...changes.values()];
}

/**
 * MOUNT_PUBLISH handler. A queue batch can hold several companies, and each
 * company's push is debounced on its own key, so this function only fans the
 * batch out: one `carbon/mount-publish.changed` per company and entity type.
 */
export const mountPublishEventFunction = inngest.createFunction(
  {
    id: "event-handler-mount-publish",
    retries: 3,
    triggers: { event: "carbon/event-mount-publish" }
  },
  async ({ event, step }) => {
    const { records } = MountPublishPayloadSchema.parse(event.data);
    const changes = mountChangesToPush(records);

    if (changes.length > 0) {
      await step.sendEvent(
        "fan-out-mount-publish",
        changes.map((data) => ({
          name: "carbon/mount-publish.changed" as const,
          data
        }))
      );
    }

    return { records: records.length, changes: changes.length };
  }
);
