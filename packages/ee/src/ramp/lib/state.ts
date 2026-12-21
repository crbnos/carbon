// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database, Json } from "@carbon/database";
import {
  type Kysely,
  type KyselyDatabase,
  type KyselyTx,
  withTransaction
} from "@carbon/database/client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PENDING_APP_REMOVAL } from "../../integrations/pending-app";
import {
  type IntegrationStatePatch,
  patchIntegrationState
} from "../../integrations/secrets";
import {
  lockIntegrationState,
  patchIntegrationStateIn
} from "../../integrations/state-transaction";
import {
  planRampEnvironmentMove,
  RAMP_SETUP_ENTITY_TYPES,
  type RampEnvironment,
  rampEnvironmentOf,
  storedRampEnvironment
} from "../hosts";
import type { RampCredentials, RampCursors } from "./models";
import { rampBillPaymentFallbacksCleared } from "./modes";

const RAMP = "ramp";

const RAMP_SETTINGS_PATHS = [
  "entityId",
  "cardLiabilityAccountId",
  "statementBankAccountId",
  "cashbackIncomeAccountId",
  "reimbursementBankAccountId",
  "billPaymentBankAccountId",
  "billPaymentCardAccountId",
  "pullTransactions",
  "pullBills",
  "pullReimbursements",
  "pushPurchaseOrders",
  "pushInvoices",
  "pullOrderBills",
  "pushBillAdjustments",
  "pullPaidBills",
  "pullVendors",
  "pullOrderCardReceipts",
  "pushInvoiceFiles",
  "pushPurchaseOrderFiles"
] as const;

type RampSettingsPath = (typeof RAMP_SETTINGS_PATHS)[number];

function settingsPatch(metadata: Record<string, unknown>) {
  const patch: Record<string, Json | undefined> = {};
  const remove: string[] = [];

  for (const path of RAMP_SETTINGS_PATHS) {
    if (!Object.hasOwn(metadata, path)) continue;
    const value = metadata[path as RampSettingsPath];
    if (value === undefined || value === null || value === "") {
      remove.push(path);
    } else {
      patch[path] = value as Json;
    }
  }

  for (const path of rampBillPaymentFallbacksCleared(metadata)) {
    delete patch[path];
    if (!remove.includes(path)) remove.push(path);
  }

  return { patch, remove };
}

async function patchRampState(
  serviceRole: SupabaseClient<Database>,
  companyId: string,
  patch: IntegrationStatePatch
) {
  return patchIntegrationState(serviceRole, companyId, RAMP, patch);
}

/** Settings owns only the flat account/entity/toggle fields declared above. */
export async function patchRampSettings(
  serviceRole: SupabaseClient<Database>,
  companyId: string,
  args: {
    metadata: Record<string, unknown>;
    active?: boolean;
    updatedBy?: string;
  }
) {
  const { patch, remove } = settingsPatch(args.metadata);
  return patchRampState(serviceRole, companyId, {
    metadata: patch,
    removeMetadata: remove,
    active: args.active,
    updatedBy: args.updatedBy
  });
}

/** What a connect saves: the token set, the environment and the app. */
export type RampOAuthConnection = {
  credentials: Extract<RampCredentials, { type: "oauth2" }>;
  updatedBy: string;
  /**
   * The install mode, read off the SIGNED OAuth state. Owned by this save
   * because it is settled at connect time and never again — it decides which
   * scopes were requested, so a later settings save must not be able to move it.
   */
  syncMode?: string;
  /** What the token response actually granted (RFC 6749 §3.3). */
  grantedScopes?: string[];
  /**
   * Which system holds Ramp's accounting connection. UNDEFINED means unknown,
   * not absent — Carbon may be unable to read it at all (see the open question
   * in `.ai/plans/implemented/2026-09-23-spend-push-only-mode.md`).
   */
  accountingConnectionProvider?: string;
};

/**
 * Refused: the company is held in another environment
 * (`planRampEnvironmentMove`). `locked`: the install is live there. `synced`:
 * documents synced there.
 */
export class RampEnvironmentLockedError extends Error {
  readonly environment: RampEnvironment;
  readonly reason: "locked" | "synced";

  constructor(environment: RampEnvironment, reason: "locked" | "synced") {
    super(
      reason === "locked"
        ? `Ramp is connected to ${environment}; uninstall it to connect another environment`
        : `Documents synced with Ramp ${environment}; the company stays in that environment`
    );
    this.name = "RampEnvironmentLockedError";
    this.environment = environment;
    this.reason = reason;
  }
}

/**
 * Whether a document synced with Ramp for the company: any Ramp mapping that
 * is not setup (`RAMP_SETUP_ENTITY_TYPES`).
 */
export async function hasRampSyncedDocuments(
  db: Kysely<KyselyDatabase> | KyselyTx,
  companyId: string
): Promise<boolean> {
  const row = await db
    .selectFrom("externalIntegrationMapping")
    .select("id")
    .where("companyId", "=", companyId)
    .where("integration", "=", RAMP)
    .where("entityType", "not in", [...RAMP_SETUP_ENTITY_TYPES])
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Save a connect's grant. A connect through the deployment's app removes any
 * own app a previous connect left, and every connect removes the pending app.
 * When the grant is in another environment than the stored connection, the
 * state naming the old environment's objects goes in the same transaction:
 * the save and the clean-up commit together or not at all. Under the row's
 * patch lock, so a concurrent connect sees this one's environment.
 *
 * @throws RampEnvironmentLockedError when the install is live in another
 * environment, or documents synced there; the database error otherwise, the
 * one-active-per-role trigger's unique violation included. Nothing is changed
 * either way.
 */
export async function saveRampOAuthConnection(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  connection: RampOAuthConnection
): Promise<void> {
  const environment = rampEnvironmentOf(connection.credentials.environment);
  await withTransaction(db, async (trx) => {
    await lockIntegrationState(trx, companyId, RAMP);
    const stored = await trx
      .selectFrom("companyIntegration")
      .select(["active", "metadata"])
      .where("id", "=", RAMP)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    const storedEnvironment = storedRampEnvironment(stored?.metadata);
    const move = planRampEnvironmentMove(
      stored && {
        active: stored.active === true,
        environment: storedEnvironment,
        synced:
          storedEnvironment !== environment &&
          (await hasRampSyncedDocuments(trx, companyId))
      },
      environment
    );
    if (move === "locked" || move === "synced") {
      throw new RampEnvironmentLockedError(storedEnvironment, move);
    }
    if (move === "moved") await deleteRampEnvironmentRows(trx, companyId);
    await patchIntegrationStateIn(
      trx,
      companyId,
      RAMP,
      rampOAuthPatch(connection, move === "moved")
    );
  });
}

/** `environmentChanged` adds the old environment's state to the removals. */
function rampOAuthPatch(
  connection: RampOAuthConnection,
  environmentChanged: boolean
): IntegrationStatePatch {
  const { credentials } = connection;
  const secrets: Record<string, Json | undefined> = {
    "credentials.accessToken": credentials.accessToken
  };
  const metadata: Record<string, Json | undefined> = {
    "credentials.type": credentials.type,
    "credentials.environment": rampEnvironmentOf(credentials.environment)
  };
  if (connection.syncMode) metadata.syncMode = connection.syncMode;
  if (connection.grantedScopes) {
    metadata.grantedScopes = connection.grantedScopes;
  }
  if (connection.accountingConnectionProvider) {
    metadata.accountingConnectionProvider =
      connection.accountingConnectionProvider;
  }

  const removeMetadata = [...PENDING_APP_REMOVAL.removeMetadata];
  const removeSecrets = [...PENDING_APP_REMOVAL.removeSecrets];
  if (credentials.clientId && credentials.clientSecret) {
    metadata["credentials.clientId"] = credentials.clientId;
    secrets["credentials.clientSecret"] = credentials.clientSecret;
  } else {
    removeMetadata.push("credentials.clientId");
    removeSecrets.push("credentials.clientSecret");
  }
  if (credentials.expiresAt) {
    metadata["credentials.expiresAt"] = credentials.expiresAt;
  } else {
    removeMetadata.push("credentials.expiresAt");
  }
  if (credentials.refreshToken) {
    secrets["credentials.refreshToken"] = credentials.refreshToken;
  } else {
    removeSecrets.push("credentials.refreshToken");
  }
  if (environmentChanged) {
    // A key this connect writes (`accountingConnectionProvider`) is set again
    // by the patch: removals apply first.
    removeMetadata.push(...RAMP_ENVIRONMENT_STATE.metadata);
    removeSecrets.push(...RAMP_ENVIRONMENT_STATE.secrets);
  }

  return {
    metadata,
    secrets,
    removeMetadata,
    removeSecrets,
    active: true,
    updatedBy: connection.updatedBy
  };
}

/** Refresh does not own or replace the refresh token. */
export async function patchRampRefreshedTokens(
  serviceRole: SupabaseClient<Database>,
  companyId: string,
  tokens: { accessToken: string; expiresAt: string }
) {
  return patchRampState(serviceRole, companyId, {
    metadata: { "credentials.expiresAt": tokens.expiresAt },
    secrets: { "credentials.accessToken": tokens.accessToken }
  });
}

export async function patchRampConnection(
  serviceRole: SupabaseClient<Database>,
  companyId: string,
  connectionId: string
) {
  return patchRampState(serviceRole, companyId, {
    metadata: { connectionId }
  });
}

export async function patchRampWebhook(
  serviceRole: SupabaseClient<Database>,
  companyId: string,
  webhook: { webhookId: string; webhookSecret: string }
) {
  return patchRampState(serviceRole, companyId, {
    metadata: { webhookId: webhook.webhookId },
    secrets: { webhookSecret: webhook.webhookSecret }
  });
}

/**
 * Refresh which system Ramp reports as holding its accounting connection.
 *
 * Unlike the OAuth patch, this one CLEARS the field when nobody is connected.
 * The value was written once at connect and never revisited, so a peer that
 * later disconnected left the details drawer naming it forever — a stored
 * snapshot presented as current fact. Passing `undefined` removes it, which is
 * the honest rendering of "nobody holds the seat".
 *
 * Only call this when the answer is KNOWN. A failed read must leave the previous
 * value alone rather than erase it (see `convergeRamp`).
 */
export async function patchRampAccountingConnectionProvider(
  serviceRole: SupabaseClient<Database>,
  companyId: string,
  providerName: string | undefined
) {
  return providerName
    ? patchRampState(serviceRole, companyId, {
        metadata: { accountingConnectionProvider: providerName }
      })
    : patchRampState(serviceRole, companyId, {
        removeMetadata: ["accountingConnectionProvider"]
      });
}

export async function patchRampCursor(
  serviceRole: SupabaseClient<Database>,
  companyId: string,
  key: keyof NonNullable<RampCursors>,
  value: string
) {
  return patchRampState(serviceRole, companyId, {
    metadata: { [`cursors.${key}`]: value }
  });
}

/**
 * What names one Ramp environment's objects. Ids from one environment do not
 * exist in the other, so a connect that moves the company to the other
 * environment removes these (`saveRampOAuthConnection`). A reconnect in the
 * same environment keeps them. A move happens only before any document
 * synced, so the only links left are setup's (`RAMP_SETUP_ENTITY_TYPES`).
 */
const RAMP_ENVIRONMENT_STATE = {
  metadata: [
    "connectionId",
    "webhookId",
    // The entity filter names an entity of the old environment; convergence
    // refuses an id the new one does not have.
    "entityId",
    "cursors",
    "accountingConnectionProvider",
    "grantedScopes"
  ],
  secrets: ["webhookSecret"]
} as const;

/**
 * Delete the rows that name the old environment's objects: setup's links,
 * which the new environment's install pushes again, and the Sync Activity
 * warnings, inbound and outbound, since each names an item or a draft of the
 * old environment. A pending push stays: it is Carbon's work still to send.
 */
async function deleteRampEnvironmentRows(trx: KyselyTx, companyId: string) {
  await trx
    .deleteFrom("externalIntegrationMapping")
    .where("companyId", "=", companyId)
    .where("integration", "=", RAMP)
    .where("entityType", "in", [...RAMP_SETUP_ENTITY_TYPES])
    .execute();
  await trx
    .deleteFrom("accountingSyncOperation")
    .where("companyId", "=", companyId)
    .where("integration", "=", RAMP)
    .where((eb) =>
      eb.or([
        eb("direction", "=", "pull-from-accounting"),
        eb("status", "=", "Warning")
      ])
    )
    .execute();
}

/**
 * Forget what an uninstall took down at Ramp, and a pending app of a connect
 * that never came back, so a later install starts from Ramp's actual state.
 */
export async function clearRampConnectionState(
  serviceRole: SupabaseClient<Database>,
  companyId: string
) {
  return patchRampState(serviceRole, companyId, {
    removeMetadata: [
      "connectionId",
      "webhookId",
      ...PENDING_APP_REMOVAL.removeMetadata
    ],
    removeSecrets: ["webhookSecret", ...PENDING_APP_REMOVAL.removeSecrets]
  });
}
