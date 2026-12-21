// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Mount NC loop for one company: send the NCs Mount does not have yet, read
 * Mount's status every few minutes, and complete in Carbon the NCs Mount
 * closed once their wait is over. The completion runs the ERP's
 * `complete-issue-with-disposition` posting as the system, so the stock rules
 * of the Complete button apply; a refusal lists the NC as ready to complete.
 *
 * One run per company at a time: a run still going when the next minute's
 * event arrives makes that event skip, as every step picks up where the last
 * run stopped. What a person asks for (a retry, a read now) is written before
 * the event is sent, so a skipped event loses nothing.
 *
 * A run that fails after its retries records why on the integration, and the
 * next run that goes through clears it, so the Non-conformances tab says why
 * Mount stopped being read.
 */
import { posting } from "@carbon/api/postings.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import {
  isMountNcReadDue,
  loadMountNcState,
  MOUNT_INTEGRATION_ID,
  type MountNcNotification,
  prepareDueMountNcCompletions,
  readMountNcs,
  recordMountNcCompletion,
  recordMountNcRunError,
  sendNewMountNcs
} from "@carbon/ee/mount.server";
import { trigger } from "@carbon/lib/trigger";
import { getLogger } from "@carbon/logger";
import { NotificationEvent } from "@carbon/notifications";
import { datetime } from "@carbon/utils/datetime";
import z from "zod";
import { getJobDatabaseClient } from "../../../db";
import { inngest } from "../../client";
import { MOUNT_COMPANY_CONCURRENCY } from "./mount-publish";

const log = getLogger("jobs", "mount-nc-sync");

const MountNcSyncPayloadSchema = z.object({ companyId: z.string() });

export const mountNcSyncFunction = inngest.createFunction(
  {
    id: "mount-nc-sync",
    retries: 2,
    concurrency: [MOUNT_COMPANY_CONCURRENCY],
    singleton: { key: "event.data.companyId", mode: "skip" },
    onFailure: async ({ event, error }) => {
      const payload = MountNcSyncPayloadSchema.safeParse(event.data.event.data);
      if (!payload.success) return;
      await recordMountNcRunError(
        getCarbonServiceRole(),
        payload.data.companyId,
        { message: error.message, at: datetime.timestamp() }
      );
    },
    triggers: { event: "carbon/mount-nc-sync" }
  },
  async ({ event, step }) => {
    const payload = MountNcSyncPayloadSchema.parse(event.data);
    const { companyId } = payload;
    const context = () => ({
      serviceRole: getCarbonServiceRole(),
      db: getJobDatabaseClient(),
      companyId,
      now: datetime.timestamp()
    });
    const withState = async <T>(
      fn: (
        ctx: ReturnType<typeof context>,
        state: NonNullable<Awaited<ReturnType<typeof loadMountNcState>>>
      ) => Promise<T>
    ): Promise<T | null> => {
      const ctx = context();
      const state = await loadMountNcState(ctx.serviceRole, companyId);
      return state ? fn(ctx, state) : null;
    };

    const sent = await step.run("send", () =>
      withState(async (ctx, state) => ({
        ...(await sendNewMountNcs(ctx, state)),
        hadRunError: state.metadata.ncRunError != null
      }))
    );
    if (sent === null) return { enabled: false };

    const read = await step.run("read", () =>
      withState(async (ctx, state) => {
        if (!isMountNcReadDue(state.metadata, ctx.now)) return null;
        return readMountNcs(ctx, state);
      })
    );
    // Their own step, so a later step that fails cannot lose them. A retried
    // read does not repeat them: the links it wrote already hold the change.
    if (read && read.notifications.length > 0) {
      await step.run("notify-read", () =>
        notify(companyId, read.notifications)
      );
    }

    const notifications: MountNcNotification[] = [];
    const prepared = await step.run("prepare-completions", () =>
      withState((ctx, state) => prepareDueMountNcCompletions(ctx, state))
    );
    if (prepared) notifications.push(...prepared.notifications);

    let completed = 0;
    for (const due of prepared?.due ?? []) {
      const outcome = await step.run(`complete-${due.ncId}`, async () => {
        const result = await posting(
          "complete-issue-with-disposition",
          { db: getJobDatabaseClient(), companyId, userId: "system" },
          {
            nonConformanceId: due.ncId,
            disposition: due.disposition,
            serialOnly: due.serialOnly
          }
        );
        if (result.error?.category === "internal") {
          // Not a refusal: the NC stays due, and the next run tries again.
          log.error("Failed to complete an NC Mount closed", {
            companyId,
            ncId: due.ncId,
            error: result.error
          });
          return null;
        }
        return result.error
          ? { ok: false as const, reason: result.error.message }
          : {
              ok: true as const,
              closedNow: result.data.closedNow,
              warning: result.data.warning ?? null
            };
      });
      if (!outcome) continue;
      // Its own step: a retried record must not run the posting again, which
      // would answer closedNow false and record the completion as a person's.
      const notification = await step.run(`record-${due.ncId}`, () =>
        recordMountNcCompletion(context(), due, outcome)
      );
      if (outcome.ok) completed++;
      if (notification) notifications.push(notification);
    }

    if (notifications.length > 0) {
      await step.run("notify", () => notify(companyId, notifications));
    }

    if (sent.hadRunError) {
      await step.run("clear-run-error", () =>
        recordMountNcRunError(getCarbonServiceRole(), companyId, null)
      );
    }

    return {
      enabled: true,
      sent: { sent: sent.sent, failed: sent.failed },
      read: read ? { read: read.read, updated: read.updated } : null,
      due: prepared?.due.length ?? 0,
      completed,
      notified: (read?.notifications.length ?? 0) + notifications.length
    };
  }
);

async function notify(companyId: string, notifications: MountNcNotification[]) {
  let sent = 0;
  for (const notification of notifications) {
    for (const userId of notification.recipients) {
      try {
        await trigger("notify", {
          event: NotificationEvent.IntegrationSync,
          companyId,
          documentId: MOUNT_INTEGRATION_ID,
          title: notification.title,
          body: notification.body,
          recipient: { type: "user", userId }
        });
        sent++;
      } catch (error) {
        log.error("Failed to send a Mount NC notification", {
          companyId,
          ncId: notification.ncId,
          error
        });
      }
    }
  }
  return { sent };
}
