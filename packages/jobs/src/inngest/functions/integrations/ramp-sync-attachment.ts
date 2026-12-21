// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  pushRampAttachments,
  RAMP_ATTACHMENT_ENTITY,
  RAMP_ATTACHMENT_REFUSED,
  type RampProvider
} from "@carbon/ee/ramp.server";
import { isStorageNotFound, storage } from "@carbon/files";
import { today } from "@internationalized/date";
import type { getJobDatabaseClient } from "../../../db";
import { getSweepFloorDate } from "./accounting-sync-operations";
import {
  type RampSyncLedgerContext,
  recordRampSyncFailures,
  resolveRampSyncOperations
} from "./ramp-sync-shared";

/**
 * Sends the files Ramp lacks and keeps their Sync Activity rows. Does nothing
 * for a company that turned on no files.
 */
export async function sendRampAttachments(
  ctx: RampSyncLedgerContext,
  args: {
    db: ReturnType<typeof getJobDatabaseClient>;
    provider: RampProvider;
    /** Reads a stored file; the company's bucket unless a test replaces it. */
    readFile?: (path: string) => Promise<Blob | null>;
    /** How long the run starts new uploads. */
    budgetMs?: number;
  }
) {
  const { client: ramp, fileTargets: targets } = args.provider;
  if (targets.length === 0) {
    return { sent: 0, failed: 0, refused: 0, more: false };
  }
  const pushed = await pushRampAttachments({
    db: args.db,
    ramp,
    companyId: ctx.companyId,
    userId: ctx.createdBy,
    targets,
    floor: getSweepFloorDate({ todayIso: today("UTC").toString() }),
    readFile: args.readFile ?? ((path) => readCompanyFile(ctx, path)),
    budgetMs: args.budgetMs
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
  await resolveRampSyncOperations(ctx, {
    ...scope,
    entityIds: [...pushed.sent, ...pushed.settled]
  });
  return {
    sent: pushed.sent.length,
    failed: pushed.failed.length + pushed.refused.length,
    refused: pushed.refused.length,
    more: pushed.more
  };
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
