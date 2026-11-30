// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
// The deep subpaths, not the `@carbon/ee` root: that barrel pulls in integration
// config files whose `msg` macro is untransformed outside a Vite build.
import {
  ConnectionRefreshTimeoutError,
  ConnectionRevokedError,
  ConnectionSecretUnavailableError,
  connectionUsable,
  type IntegrationConnection,
  missingScopes,
  type OAuth2RefreshConfig,
  readConnection,
  readConnectionCredential,
  resolveConnectionAuth
} from "@carbon/ee/integrations/connections";
import { readNativeCredential } from "@carbon/ee/integrations/native-credential";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  type AllowlistCredential,
  allowlistEntry,
  nativeConnectionId,
  type PastedAuthType
} from "./allowlist";
import { buildRefreshConfig, requiredScopesFor } from "./oauth";

/** Why a connection cannot act for a piece right now. Each caller words it. */
export type PieceAuthFailure =
  /** Not this company's connection, or another piece's. */
  | { reason: "no-connection" }
  /** Usable, but predates a scope the piece now needs. */
  | { reason: "missing-scopes" }
  /** Another caller holds the refresh claim — transient, a retry fixes it. */
  | { reason: "refreshing" }
  /** Revoked, or its token cannot be read — a person must reconnect it. */
  | { reason: "reconnect" }
  /** A native card the piece reads is not installed, or holds no such secret. */
  | { reason: "not-set-up"; integration: string }
  /** The native card's own check refused its secret (a live key outside
   * production); `message` is that card's own words. */
  | { reason: "refused"; message: string }
  /** The piece's OAuth app could not be loaded: ours, not the account's. */
  | { reason: "misconfigured"; cause: unknown }
  /** Anything else the token refresh or the credential read threw. */
  | { reason: "failed"; cause: unknown };

export type PieceAuth =
  /** `auth` is the value the piece's `run()` and `options()` receive as
   * `context.auth` — already in the shape the piece declares (`pieceAuthValue`). */
  { ok: true; auth: unknown } | ({ ok: false } & PieceAuthFailure);

/** Every sign-in a piece's `context.auth` can be built for. */
export type PieceAuthType = "OAUTH2" | PastedAuthType;

/**
 * The ONE place that knows the shape a piece's `context.auth` takes per auth type,
 * from what Carbon stores for it. The OAuth value stays `{ access_token }` exactly —
 * the three OAuth pieces read that and nothing more. The other three are the
 * framework's connection values (`@activepieces/shared` `app-connection.ts`):
 * a `SECRET_TEXT` piece reads `auth.secret_text`, a `BASIC_AUTH` piece
 * `auth.username` / `auth.password`, a `CUSTOM_AUTH` piece `auth.props.<key>`.
 *
 * Throws when the stored value cannot be one of its type: a bag edited by hand, or
 * written for another type, must fail here rather than reach the vendor as
 * `undefined`.
 */
export function pieceAuthValue(type: PieceAuthType, stored: unknown): unknown {
  switch (type) {
    case "OAUTH2":
      if (typeof stored !== "string") break;
      return { access_token: stored };
    case "SECRET_TEXT":
      if (typeof stored !== "string") break;
      return { type: "SECRET_TEXT", secret_text: stored };
    case "BASIC_AUTH": {
      if (typeof stored !== "object" || stored === null) break;
      const { username, password } = stored as Record<string, unknown>;
      if (typeof username !== "string" || typeof password !== "string") break;
      return { type: "BASIC_AUTH", username, password };
    }
    case "CUSTOM_AUTH":
      if (typeof stored !== "object" || stored === null) break;
      if (Array.isArray(stored)) break;
      return { type: "CUSTOM_AUTH", props: stored };
  }
  throw new Error(`The stored credential is not a ${type} credential.`);
}

/**
 * What a piece runs with, through one connection — the ONE copy of "read the
 * credential, check it is this piece's, refresh it if it is OAuth", shared by the
 * step runner, the builder's property options and Gmail's send, so they cannot
 * drift. The row's `oauth` or `credential` decides which source is read:
 *
 * 1. OAuth: the connection row, its scopes and the refresh (`resolveConnectionAuth`).
 * 2. Pasted: the connection row and its Vault bag (`readConnectionCredential`). No
 *    scopes, no refresh.
 * 3. Native: one secret of a native card (`readNativeCredential`). `connectionId`
 *    must be `nativeConnectionId(integration)`; no connection row exists.
 *
 * `serviceClient` must be the service role: the vault RPCs are granted to it
 * alone, and the row's RLS asks for `settings_view`, which a workflow author
 * need not have. Every query is scoped by `companyId`, which the caller takes
 * from the run or the request — never from the definition. A failed row read
 * throws rather than reading as "no connection".
 */
export async function resolvePieceAuth(
  serviceClient: SupabaseClient<Database>,
  companyId: string,
  pieceName: string,
  connectionId: string
): Promise<PieceAuth> {
  const entry = allowlistEntry(pieceName);
  if (entry === undefined) return { ok: false, reason: "no-connection" };

  if (entry.credential?.integration !== undefined) {
    return resolveNativeAuth(
      serviceClient,
      companyId,
      entry.credential,
      connectionId
    );
  }

  const owned = await readConnection(serviceClient, companyId, connectionId);
  if (owned === null || owned.pieceName !== pieceName) {
    return { ok: false, reason: "no-connection" };
  }

  if (entry.credential !== undefined) {
    return resolvePastedAuth(serviceClient, entry.credential.type, owned);
  }
  return resolveOAuth(serviceClient, companyId, pieceName, owned);
}

async function resolveOAuth(
  serviceClient: SupabaseClient<Database>,
  companyId: string,
  pieceName: string,
  owned: IntegrationConnection
): Promise<PieceAuth> {
  // Deterministic first: an under-scoped account fails here, without a vendor
  // call and without partial side effects.
  if (missingScopes(owned, await requiredScopesFor(pieceName)).length > 0) {
    return { ok: false, reason: "missing-scopes" };
  }

  // Apart from the refresh below: a missing package or an unset OAuth env var
  // has nothing to do with the account, and reconnecting cannot fix it.
  let oauth: OAuth2RefreshConfig;
  try {
    oauth = await buildRefreshConfig(pieceName);
  } catch (cause) {
    return { ok: false, reason: "misconfigured", cause };
  }

  try {
    const { accessToken } = await resolveConnectionAuth(
      serviceClient,
      companyId,
      owned.id,
      oauth
    );
    return { ok: true, auth: pieceAuthValue("OAUTH2", accessToken) };
  } catch (cause) {
    if (cause instanceof ConnectionRefreshTimeoutError) {
      return { ok: false, reason: "refreshing" };
    }
    if (
      cause instanceof ConnectionRevokedError ||
      cause instanceof ConnectionSecretUnavailableError
    ) {
      return { ok: false, reason: "reconnect" };
    }
    return { ok: false, reason: "failed", cause };
  }
}

async function resolvePastedAuth(
  serviceClient: SupabaseClient<Database>,
  type: PastedAuthType,
  owned: IntegrationConnection
): Promise<PieceAuth> {
  if (!connectionUsable(owned)) return { ok: false, reason: "reconnect" };
  try {
    const stored = await readConnectionCredential(serviceClient, owned);
    return { ok: true, auth: pieceAuthValue(type, stored) };
  } catch (cause) {
    if (
      cause instanceof ConnectionRevokedError ||
      cause instanceof ConnectionSecretUnavailableError
    ) {
      return { ok: false, reason: "reconnect" };
    }
    return { ok: false, reason: "failed", cause };
  }
}

async function resolveNativeAuth(
  serviceClient: SupabaseClient<Database>,
  companyId: string,
  credential: Extract<AllowlistCredential, { integration: string }>,
  connectionId: string
): Promise<PieceAuth> {
  // The only id a native-credential step can hold. Anything else is another
  // piece's connection (or a hand-edited node), never this card's secret.
  if (connectionId !== nativeConnectionId(credential.integration)) {
    return { ok: false, reason: "no-connection" };
  }
  try {
    const read = await readNativeCredential(serviceClient, {
      companyId,
      integration: credential.integration,
      secret: credential.secret
    });
    if (read.ok) {
      return { ok: true, auth: pieceAuthValue(credential.type, read.value) };
    }
    if (read.reason === "refused") {
      return { ok: false, reason: "refused", message: read.message };
    }
    return {
      ok: false,
      reason: "not-set-up",
      integration: credential.integration
    };
  } catch (cause) {
    return { ok: false, reason: "failed", cause };
  }
}
