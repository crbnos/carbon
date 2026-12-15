// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  pushRampAttachments,
  RAMP_ATTACHMENT_ENTITY,
  RAMP_ATTACHMENT_REFUSED,
  type RampClient
} from "@carbon/ee/ramp.server";
import { isStorageNotFound, storage } from "@carbon/files";
import { today } from "@internationalized/date";
import type { getJobDatabaseClient } from "../../../db";
import { getSweepFloorDate } from "./accounting-sync-operations";
import {
  clearUnreportedRampPushOperations,
  type RampSyncLedgerContext,
  recordRampSyncFailures,
  resolveRampSyncOperations
} from "./ramp-sync-shared";

/** Sends the files Ramp lacks and keeps their Sync Activity rows. */
export async function sendRampAttachments(
  ctx: RampSyncLedgerContext,
  args: {
    db: ReturnType<typeof getJobDatabaseClient>;
    ramp: RampClient;
    /** Reads a stored file; the company's bucket unless a test replaces it. */
    readFile?: (path: string) => Promise<Blob | null>;
  }
) {
  const before = new Date().toISOString();
  const pushed = await pushRampAttachments({
    db: args.db,
    ramp: args.ramp,
    companyId: ctx.companyId,
    userId: ctx.createdBy,
    floor: getSweepFloorDate({ todayIso: today("UTC").toString() }),
    readFile: args.readFile ?? ((path) => readCompanyFile(ctx, path))
  });
  const scope = {
    entityType: RAMP_ATTACHMENT_ENTITY,
    direction: "push-to-accounting"
  } as const;
  await recordRampSyncFailures(ctx, { ...scope, failures: pushed.failed });
  await recordRampSyncFailures(ctx, {
    ...scope,
    failures: pushed.refused,
    errorCode: RAMP_ATTACHMENT_REFUSED
  });
  await resolveRampSyncOperations(ctx, { ...scope, entityIds: pushed.sent });
  const reported = [...pushed.failed, ...pushed.refused];
  // A retried file whose bill was discarded or whose bytes are gone. After a
  // rate limit it may only be untried, so its row waits for the next run.
  if (!pushed.stopped) {
    await clearUnreportedRampPushOperations(
      { db: args.db, companyId: ctx.companyId },
      {
        entityType: scope.entityType,
        reportedIds: reported.map((item) => item.id),
        before
      }
    );
  }
  return { sent: pushed.sent.length, failed: reported.length };
}

async function readCompanyFile(
  ctx: RampSyncLedgerContext,
  path: string
): Promise<Blob | null> {
  const { data, error } = await storage(ctx.client)
    .company(ctx.companyId)
    .download(path);
  if (!error) return data;
  if (await isStorageNotFound(error)) return null;
  throw new Error(`Carbon could not read the file: ${error.message}`);
}
