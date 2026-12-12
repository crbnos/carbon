// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { KyselyTx } from "@carbon/database/client";
import { sql } from "kysely";
import type { IntegrationStatePatch } from "./secrets";

/**
 * Server-only: an integration's state read and patched in one transaction,
 * with other rows written alongside. Kept out of `./secrets`, which the
 * client-bundled `@carbon/ee` index re-exports.
 */

/**
 * Take the lock `upsert_company_integration_patch` takes, for the rest of the
 * transaction: a read under it sees the state the patch will apply to, and
 * every other patch of the row waits. Take it before reading the row.
 */
export async function lockIntegrationState(
  trx: KyselyTx,
  companyId: string,
  integrationId: string
): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${companyId}\x1f${integrationId}`}, 0))`.execute(
    trx
  );
}

/**
 * `patchIntegrationState` inside a transaction, so the patch commits or rolls
 * back with the transaction's other writes.
 *
 * @throws the database error, the one-active-per-role trigger's unique
 * violation included.
 */
export async function patchIntegrationStateIn(
  trx: KyselyTx,
  companyId: string,
  integrationId: string,
  patch: IntegrationStatePatch
): Promise<void> {
  await sql`SELECT public.upsert_company_integration_patch(
    ${companyId},
    ${integrationId},
    ${JSON.stringify(patch.metadata ?? {})}::jsonb,
    ${JSON.stringify(patch.secrets ?? {})}::jsonb,
    ${patch.removeMetadata ?? []}::text[],
    ${patch.removeSecrets ?? []}::text[],
    ${patch.active ?? null}::boolean,
    ${patch.updatedBy ?? null}::text
  )`.execute(trx);
}
