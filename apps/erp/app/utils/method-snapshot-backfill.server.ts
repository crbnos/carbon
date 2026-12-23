// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { inngest } from "@carbon/jobs/inngest";
import type { Events } from "@carbon/lib/events";
import { getLogger } from "@carbon/logger";
import { staticSchema } from "inngest";
import { snapshotMakeMethod } from "~/modules/items/items.service";
import { getDatabaseClient } from "~/services/database.server";

const logger = getLogger("erp", "method-snapshot-backfill");

const BATCH = 100;

/**
 * Snapshots every Active make method version that has none, so a job copied
 * before snapshots existed can still name a version to upgrade from. Without a
 * company it finds the companies with work and sends one event each. A retry
 * is safe: a second snapshot of a method keeps the first.
 */
export const methodSnapshotBackfillFunction = inngest.createFunction(
  {
    id: "method-snapshot-backfill",
    retries: 3,
    concurrency: { limit: 1, key: "event.data.companyId" },
    triggers: {
      event: "carbon/method-snapshot-backfill",
      schema: staticSchema<Events["carbon/method-snapshot-backfill"]["data"]>()
    }
  },
  async ({ event, step }) => {
    const { companyId, userId } = event.data;

    if (!companyId) {
      const companyIds = await step.run("find-companies", () =>
        unsnapshottedCompanies()
      );
      if (companyIds.length > 0) {
        await step.sendEvent(
          "fan-out",
          companyIds.map((id) => ({
            name: "carbon/method-snapshot-backfill" as const,
            data: { companyId: id, userId }
          }))
        );
      }
      return { companies: companyIds.length };
    }

    // Keyset by id: a method that keeps failing is passed over, not retried
    // forever.
    let after = "";
    let snapshotted = 0;
    for (let batch = 0; ; batch++) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      const result = await step.run(`snapshot-${batch}`, () =>
        snapshotBatch({ companyId, userId, after })
      );
      snapshotted += result.snapshotted;
      if (result.lastId === null) break;
      after = result.lastId;
    }
    return { snapshotted };
  }
);

async function unsnapshottedCompanies(): Promise<string[]> {
  const rows = await getDatabaseClient()
    .selectFrom("makeMethod as m")
    .select("m.companyId")
    .distinct()
    .where("m.status", "=", "Active")
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom("methodVersionSnapshot as s")
            .select("s.id")
            .whereRef("s.makeMethodId", "=", "m.id")
            .whereRef("s.companyId", "=", "m.companyId")
        )
      )
    )
    .execute();
  return rows.map((row) => row.companyId);
}

/** Snapshots the next batch of a company's Active versions after `after`. */
export async function snapshotBatch({
  companyId,
  userId,
  after
}: {
  companyId: string;
  userId: string;
  after: string;
}): Promise<{ snapshotted: number; lastId: string | null }> {
  const db = getDatabaseClient();
  const methods = await db
    .selectFrom("makeMethod as m")
    .select("m.id")
    .where("m.companyId", "=", companyId)
    .where("m.status", "=", "Active")
    .where("m.id", ">", after)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom("methodVersionSnapshot as s")
            .select("s.id")
            .whereRef("s.makeMethodId", "=", "m.id")
            .whereRef("s.companyId", "=", "m.companyId")
        )
      )
    )
    .orderBy("m.id")
    .limit(BATCH)
    .execute();

  let snapshotted = 0;
  for (const { id } of methods) {
    try {
      // One transaction per method: the read and the snapshot agree, and a
      // failure costs only that method.
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      await db
        .transaction()
        .execute((trx) =>
          snapshotMakeMethod(trx, { makeMethodId: id, companyId, userId })
        );
      snapshotted++;
    } catch (error) {
      logger.error("A method version could not be snapshotted", {
        companyId,
        makeMethodId: id,
        error
      });
    }
  }
  return {
    snapshotted,
    lastId: methods.length === BATCH ? methods.at(-1)!.id : null
  };
}
