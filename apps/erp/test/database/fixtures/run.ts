// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Draft revenue recognition runs for the live-database regressions, on top of
// the payment fixture's company.
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import type { RunType } from "@carbon/database/run-type";
import { claimScheduleRows } from "~/modules/accounting/accounting.service";

/** A Draft run for `periodEnd` holding exactly `scheduleIds`, claimed the way
 *  a proposal claims them. Returns the run's id. */
export async function holdInDraftRun(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  scheduleIds: string[],
  periodEnd = "2026-09-30",
  type: RunType = "Revenue Recognition"
): Promise<string> {
  const id = `${companyId}-${type === "Lease" ? "lr" : "rr"}-run`;
  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto("revenueRecognitionRun")
      .values({
        id,
        runId: type === "Lease" ? "LR-TEST" : "RR-TEST",
        type,
        periodEnd,
        status: "Draft",
        companyId,
        createdBy: "system"
      })
      .execute();
    const rows = await trx
      .selectFrom("revenueRecognitionSchedule")
      .select(["id", "amount"])
      .where("companyId", "=", companyId)
      .where("id", "in", scheduleIds)
      .execute();
    await claimScheduleRows(trx, id, rows, {
      companyId,
      periodEnd,
      userId: "system"
    });
  });
  return id;
}
