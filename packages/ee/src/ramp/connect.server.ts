// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { classify } from "@carbon/database/database-error";
import { getLogger } from "@carbon/logger";
import {
  discardPendingOAuthApp,
  type PendingOAuthApp,
  readPendingOAuthApp
} from "../integrations/pending-app";
import { rampOnInstall } from "./hooks.server";
import {
  buildRampClient,
  exchangeRampOAuthCode,
  planRampCallbackApp
} from "./lib/connection";
import {
  isRampSeatConflict,
  resolveConnectedProviderName
} from "./lib/connection-status";
import {
  RampEnvironmentLockedError,
  saveRampOAuthConnection
} from "./lib/state";
import { rampConnectScopes } from "./scopes";

const RAMP = "ramp";

const logger = getLogger("ee", "ramp", "connect");

/** Why a Ramp connect ended without a connection: a code the integrations page explains. */
export type RampConnectFailure =
  | "denied"
  | "missing-scope"
  | "invalid-response"
  | "invalid-environment"
  | "app-missing"
  | "app-unreadable"
  | "token-exchange"
  | "environment-locked"
  | "environment-synced"
  | "role-conflict"
  | "save-failed"
  | "seat-conflict"
  | "install-failed";

/** Ramp's redirect back, as the callback route parsed it. */
export type RampCallback =
  | { code: string }
  | { error: "denied" | "missing-scope" | "invalid-response" };

/** What the connect signed into its state: the mode, the environment and the app. */
export type RampConnectState = {
  mode?: string;
  environment?: string;
  clientId?: string;
  pendingAppId?: string;
};

/** The settings stored on the company's Ramp install, if it has one. */
async function readStoredRampSettings(
  db: Kysely<KyselyDatabase>,
  companyId: string
): Promise<unknown> {
  const row = await db
    .selectFrom("companyIntegration")
    .select("metadata")
    .where("id", "=", RAMP)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  return row?.metadata;
}

/**
 * Finish a Ramp connect after consent, from a state already consumed. The
 * environment and the app come off the signed state; an own app's secret from
 * the vault, staged by the connect that issued the state. Exchanges the code
 * at that environment with that app, saves the grant
 * (`saveRampOAuthConnection`), then runs the install converge. Nothing about
 * the live connection changes before the exchange succeeds.
 *
 * The state is spent, so an own app it staged can no longer be used: every
 * failure before the save removes it, unless a later connect has staged its
 * own since.
 */
export async function completeRampConnect(args: {
  db: Kysely<KyselyDatabase>;
  companyId: string;
  userId: string;
  state: RampConnectState;
  callback: RampCallback;
  /** Byte for byte the redirect URI the authorize URL carried. */
  redirectUri: string;
}): Promise<{ connected: true } | { failed: RampConnectFailure }> {
  const { db, companyId, userId, state, callback } = args;

  const failed = async (reason: RampConnectFailure) => {
    if (state.pendingAppId) {
      try {
        await discardPendingOAuthApp(db, companyId, RAMP, state.pendingAppId);
      } catch (error) {
        logger.error("Could not discard the pending Ramp app", {
          companyId,
          error
        });
      }
    }
    return { failed: reason } as const;
  };

  if ("error" in callback) return failed(callback.error);

  let pending: PendingOAuthApp | null = null;
  if (state.clientId) {
    try {
      pending = await readPendingOAuthApp(
        getCarbonServiceRole(),
        companyId,
        RAMP
      );
    } catch (error) {
      logger.error("Could not read the pending Ramp app", { companyId, error });
      return failed("app-unreadable");
    }
  }
  const target = planRampCallbackApp(state, pending);
  if ("error" in target) {
    logger.error("Ramp connect refused: no app for the signed state", {
      companyId,
      reason: target.error
    });
    return failed(target.error);
  }

  let exchanged: Awaited<ReturnType<typeof exchangeRampOAuthCode>>;
  try {
    exchanged = await exchangeRampOAuthCode(
      callback.code,
      args.redirectUri,
      target
    );
  } catch (error) {
    logger.error("Ramp token exchange failed", { error, companyId });
    return failed("token-exchange");
  }
  const { credentials, grantedScopes } = exchanged;

  try {
    await saveRampOAuthConnection(db, companyId, {
      credentials,
      // A response that names no scopes granted what was requested (RFC 6749
      // §3.3). Kept empty, it would leave an earlier grant's list in place.
      grantedScopes:
        grantedScopes ??
        rampConnectScopes(
          state.mode === "push-only" ? "push-only" : "provider",
          await readStoredRampSettings(db, companyId)
        ),
      // Off the SIGNED state, never a query parameter: a user-editable value
      // would let someone consent to push-only's narrow scopes and have Carbon
      // record a provider-mode install, or the reverse.
      syncMode: state.mode,
      accountingConnectionProvider: await readAccountingConnectionProvider(
        companyId,
        credentials
      ),
      updatedBy: userId
    });
  } catch (error) {
    if (error instanceof RampEnvironmentLockedError) {
      logger.error(
        "Ramp connect refused: the company is in another environment",
        {
          companyId,
          environment: error.environment,
          reason: error.reason
        }
      );
      return failed(
        error.reason === "locked" ? "environment-locked" : "environment-synced"
      );
    }
    // Ramp's authorization already succeeded, so the honest report is
    // "another spend integration holds the slot", not a generic save failure.
    if (classify(error)?.kind === "duplicate") {
      logger.error("Ramp connect refused: a spend integration is active", {
        companyId
      });
      return failed("role-conflict");
    }
    logger.error("Failed to save Ramp integration", { error, companyId });
    return failed("save-failed");
  }

  try {
    await rampOnInstall(companyId);
  } catch (error) {
    // Ramp permits ONE connected accounting system. When another holds it,
    // "try connecting again" cannot succeed: name the conflict instead.
    if (isRampSeatConflict(error)) {
      logger.error("Ramp connect refused: its accounting seat is taken", {
        companyId
      });
      return { failed: "seat-conflict" };
    }
    logger.error("Ramp install convergence failed", { error, companyId });
    return { failed: "install-failed" };
  }

  return { connected: true };
}

/**
 * Which system Ramp reports as holding its accounting connection, or
 * undefined for both "no peer" and "Carbon could not tell": the caller must
 * not record a guess either way. Whether a token without `accounting:write`
 * may read this at all is open (`.ai/plans/implemented/2026-09-23-spend-push-only-mode.md`),
 * and recording "no peer" from a 403 would make every push-only install
 * report itself broken. The healthcheck re-reads it live.
 *
 * Never throws: the grant is valid by now, and failing the connect over an
 * informational read would strand it.
 */
async function readAccountingConnectionProvider(
  companyId: string,
  credentials: Parameters<typeof buildRampClient>[2]
): Promise<string | undefined> {
  try {
    const client = buildRampClient(
      getCarbonServiceRole(),
      companyId,
      credentials
    );
    // Filtered on status: `DELETE /accounting/connection` leaves an `unlinked`
    // tombstone that still names the old provider.
    return resolveConnectedProviderName(
      await client.getAccountingConnections()
    );
  } catch (error) {
    logger.warning(
      "Could not read Ramp accounting connections after connect; treating the owner as unknown",
      { companyId, error }
    );
    return undefined;
  }
}
