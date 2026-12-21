// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { KyselyDatabase } from "@carbon/database/client";
import { hasJobPauseHistory } from "@carbon/database/machine-time";
import { type Kysely, sql } from "kysely";

/**
 * Opens a pause for each Paused job of the company that has none, after a
 * load. The pause history is written by an interceptor on `job`
 * (`sync_job_pause_history`), which a load with triggers off never fires, and
 * a backup taken before it existed carries none. The pause is estimated from
 * the job's last change, as the migration that added it did. A pause the
 * backup brought is kept. Idempotent.
 */
export async function openMissingJobPauses(
  trx: Kysely<KyselyDatabase>,
  companyId: string
): Promise<void> {
  if (!(await hasJobPauseHistory(trx))) return;
  await sql`
    INSERT INTO "jobPause" ("companyId", "jobId", "pausedAt")
    SELECT j."companyId", j."id", COALESCE(j."updatedAt", j."createdAt")
    FROM "job" j
    WHERE j."companyId" = ${companyId}
      AND j."status" = 'Paused'
    ON CONFLICT ("jobId", "companyId") WHERE "resumedAt" IS NULL DO NOTHING
  `.execute(trx);
}
