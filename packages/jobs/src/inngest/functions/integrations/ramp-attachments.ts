// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { SpendProviderID } from "@carbon/ee/accounting";
import { RampProvider } from "@carbon/ee/ramp.server";
import { getJobDatabaseClient } from "../../../db";
import { inngest } from "../../client";
import { sendRampAttachments } from "./ramp-sync-attachment";
import { notifyRampAttention } from "./ramp-sync-shared";
import { resolveSyncProvider } from "./sync-provider";

/**
 * Sends purchase invoice files to their Ramp bills. One run per company at a
 * time: two would both find a file unsent and send it twice. An upload of
 * several files starts a run for each; those after the first find nothing left.
 */
export const rampAttachmentsFunction = inngest.createFunction(
  {
    id: "ramp-attachments",
    retries: 2,
    concurrency: { key: "event.data.companyId", limit: 1 },
    triggers: { event: "carbon/ramp-attachments" }
  },
  async ({ event, step }) => {
    const { companyId } = event.data;
    const result = await step.run("send-attachments", async () => {
      const client = getCarbonServiceRole();
      const resolved = await resolveSyncProvider(
        client,
        companyId,
        SpendProviderID.RAMP
      );
      if (!(resolved?.provider instanceof RampProvider)) {
        return { skipped: "ramp not installed/active" };
      }
      if (!resolved.provider.getSyncConfig("bill")?.enabled) {
        return { skipped: "invoice push disabled" };
      }
      const pushed = await sendRampAttachments(
        {
          client,
          companyId,
          createdBy: resolved.updatedBy ?? "system",
          trigger: "event"
        },
        { db: getJobDatabaseClient(), ramp: resolved.provider.client }
      );
      return { ...pushed, updatedBy: resolved.updatedBy };
    });
    if ("skipped" in result) return result;

    // Only a refusal needs a person: a later run repeats the other failures.
    if (result.refused > 0) {
      await step.run("notify-refused", () =>
        notifyRampAttention({
          companyId,
          userId: result.updatedBy,
          body: `Ramp refused ${result.refused} invoice file(s). Review Sync Activity in the Ramp integration`
        })
      );
    }
    // With nothing sent, Ramp is likely down: the hourly sync tries again.
    if (result.more && result.sent > 0) {
      await step.sendEvent("send-the-rest", {
        name: "carbon/ramp-attachments",
        data: { companyId }
      });
    }
    return result;
  }
);
