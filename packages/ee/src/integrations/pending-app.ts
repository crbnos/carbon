// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import {
  type Kysely,
  type KyselyDatabase,
  withTransaction
} from "@carbon/database/client";
import type { SupabaseClient } from "@supabase/supabase-js";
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
      [`${PENDING_APP}.clientId`]: app.clientId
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
 */
export async function discardPendingOAuthApp(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  integrationId: string,
  id: string
): Promise<void> {
  await withTransaction(db, async (trx) => {
    await lockIntegrationState(trx, companyId, integrationId);
    const row = await trx
      .selectFrom("companyIntegration")
      .select("metadata")
      .where("id", "=", integrationId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (getPath(row?.metadata, `${PENDING_APP}.id`) !== id) return;
    await patchIntegrationStateIn(trx, companyId, integrationId, {
      removeMetadata: PENDING_APP_REMOVAL.removeMetadata,
      removeSecrets: PENDING_APP_REMOVAL.removeSecrets
    });
  });
}
