// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import {
  type Kysely,
  type KyselyDatabase,
  withTransaction
} from "@carbon/database/client";
import { datetime } from "@carbon/utils/datetime";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sql } from "kysely";
import {
  getPath,
  patchIntegrationState,
  resolveIntegrationSecrets
} from "./secrets";
import {
  lockIntegrationState,
  patchIntegrationStateIn
} from "./state-transaction";

/**
 * A company's own OAuth app, entered in the connect step and held until its
 * consent comes back. The secret waits in the vault, never in the URL, the
 * state cookie or the plaintext metadata; the live connection is not touched
 * until the callback's code exchange succeeds.
 *
 * Every integration that stages one declares `pendingApp.clientSecret` in
 * `SECRET_KEYS`.
 */
export type PendingOAuthApp = {
  /** Random per connect; the signed state carries it, so the callback can
   * tell its own pending app from one a later connect wrote over it. */
  id: string;
  environment: string;
  clientId: string;
  clientSecret: string;
};

const PENDING_APP = "pendingApp";

/** The secret's vault path. */
const PENDING_APP_SECRET = `${PENDING_APP}.clientSecret`;

/** What removing the pending app takes out of the metadata and the vault. */
export const PENDING_APP_REMOVAL = {
  removeMetadata: [PENDING_APP],
  removeSecrets: [PENDING_APP_SECRET]
};

/**
 * Stage the app on the company's integration row. Leaves `active` as it is, so
 * an integration that is not installed yet stays uninstalled. Requires a
 * SERVICE-ROLE client.
 */
export async function stagePendingOAuthApp(
  serviceRole: SupabaseClient<Database>,
  companyId: string,
  integrationId: string,
  app: PendingOAuthApp,
  updatedBy: string
): Promise<void> {
  await patchIntegrationState(serviceRole, companyId, integrationId, {
    metadata: {
      [`${PENDING_APP}.id`]: app.id,
      [`${PENDING_APP}.environment`]: app.environment,
      [`${PENDING_APP}.clientId`]: app.clientId,
      [`${PENDING_APP}.stagedAt`]: datetime.timestamp()
    },
    secrets: { [PENDING_APP_SECRET]: app.clientSecret },
    updatedBy
  });
}

/**
 * The staged app, or null when there is none. Requires a SERVICE-ROLE client.
 *
 * @throws IntegrationSecretUnavailableError when the row names a vault entry
 * that cannot be read.
 */
export async function readPendingOAuthApp(
  serviceRole: SupabaseClient<Database>,
  companyId: string,
  integrationId: string
): Promise<PendingOAuthApp | null> {
  const { data, error } = await serviceRole
    .from("companyIntegration")
    .select("metadata, secretRef")
    .eq("id", integrationId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (error) throw error;
  if (!data?.secretRef) return null;

  // The vault holds one encrypted bag per integration row
  // (`get_integration_secret`), so the staged secret cannot be read alone: the
  // row's live tokens are decrypted with it and go no further than here.
  const resolved = await resolveIntegrationSecrets(
    serviceRole,
    companyId,
    integrationId,
    data.metadata,
    data.secretRef
  );
  const field = (name: keyof PendingOAuthApp) => {
    const value = getPath(resolved, `${PENDING_APP}.${name}`);
    return typeof value === "string" && value.length > 0 ? value : null;
  };
  const id = field("id");
  const environment = field("environment");
  const clientId = field("clientId");
  const clientSecret = field("clientSecret");
  if (!id || !environment || !clientId || !clientSecret) return null;
  return { id, environment, clientId, clientSecret };
}

/**
 * The staged app when it is the one the signed state names: same connect,
 * environment and client id. Anything else is refused, never adopted: a
 * mismatch means a later connect replaced it, or the state is not this
 * company's.
 */
export function matchPendingOAuthApp(
  pending: PendingOAuthApp | null,
  expected: { id: string; environment: string; clientId: string }
): PendingOAuthApp | null {
  if (!pending) return null;
  return pending.id === expected.id &&
    pending.environment === expected.environment &&
    pending.clientId === expected.clientId
    ? pending
    : null;
}

/**
 * Remove the staged app of a connect that ended without a connection, so its
 * secret does not wait in the vault for the next connect. Only when it is
 * still the app `id` names: a later connect's app stays. Under the patch's
 * lock, so that connect cannot stage in between the read and the removal.
 *
 * @returns Whether it was removed.
 */
export async function discardPendingOAuthApp(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  integrationId: string,
  id: string
): Promise<boolean> {
  return withTransaction(db, async (trx) => {
    await lockIntegrationState(trx, companyId, integrationId);
    const row = await trx
      .selectFrom("companyIntegration")
      .select("metadata")
      .where("id", "=", integrationId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (getPath(row?.metadata, `${PENDING_APP}.id`) !== id) return false;
    await patchIntegrationStateIn(trx, companyId, integrationId, {
      removeMetadata: PENDING_APP_REMOVAL.removeMetadata,
      removeSecrets: PENDING_APP_REMOVAL.removeSecrets
    });
    return true;
  });
}

/**
 * Remove every staged app older than `maxAgeSeconds`, the life of the state
 * its connect issued: no callback can use it any more. A connect abandoned at
 * the provider's consent never comes back to remove its own. Each goes through
 * `discardPendingOAuthApp`, so an app a connect staged since the read stays.
 *
 * @returns How many were removed.
 */
export async function discardAbandonedPendingOAuthApps(
  db: Kysely<KyselyDatabase>,
  maxAgeSeconds: number
): Promise<number> {
  const abandoned = await db
    .selectFrom("companyIntegration")
    .select([
      "companyId",
      "id",
      sql<string | null>`"metadata"->'pendingApp'->>'id'`.as("pendingAppId")
    ])
    .where(sql<boolean>`"metadata"->'pendingApp' IS NOT NULL`)
    .where(
      sql<boolean>`COALESCE(("metadata"->'pendingApp'->>'stagedAt')::timestamptz, '-infinity') < now() - make_interval(secs => ${maxAgeSeconds})`
    )
    .execute();

  let removed = 0;
  // One at a time: each takes its own row's patch lock and vault write.
  for (const row of abandoned) {
    if (!row.pendingAppId) continue;
    if (
      await discardPendingOAuthApp(db, row.companyId, row.id, row.pendingAppId)
    ) {
      removed += 1;
    }
  }
  return removed;
}
