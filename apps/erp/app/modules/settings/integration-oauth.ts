// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

type IntegrationOAuthConfig = {
  authUrl: string;
  clientId: string;
  redirectUri: string;
  scopes: string[];
};

export function buildIntegrationOAuthUrl(
  oauth: IntegrationOAuthConfig,
  state: string | undefined,
  origin: string
): string | null {
  if (!state) return null;

  const url = new URL(oauth.authUrl);
  url.searchParams.set("client_id", oauth.clientId);
  url.searchParams.set("redirect_uri", `${origin}${oauth.redirectUri}`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", state);
  url.searchParams.set("scope", oauth.scopes.join(" "));
  return url.toString();
}

export type IntegrationRole = "accounting" | "spend" | "oee";

/** Several OEE providers may be active at once, so the role has no incumbent. */
export function takesRoleSlot(
  role: IntegrationRole | undefined
): role is Exclude<IntegrationRole, "oee"> {
  return role !== undefined && role !== "oee";
}

/** The mode and scopes of a connect, or why it is refused before consent. */
export function planIntegrationConnect(args: {
  integrationId: string;
  scopes: readonly string[];
  modes: readonly { id: string; scopes: readonly string[] }[];
  requestedMode: string | null;
  /** The integrations that share this one's role slot. */
  roleIds: readonly string[];
  /** The company's active integrations. */
  activeIds: readonly (string | null)[];
}):
  | { error: "role-conflict" | "invalid-mode"; conflictsWith?: string }
  | { mode: string | undefined; scopes: readonly string[] } {
  const incumbent = args.activeIds.find(
    (id) => id && id !== args.integrationId && args.roleIds.includes(id)
  );
  if (incumbent) return { error: "role-conflict", conflictsWith: incumbent };

  if (args.modes.length === 0) return { mode: undefined, scopes: args.scopes };
  // An unrecognised or absent mode is an ERROR, never a silent default. Falling
  // back to the first mode would request `accounting:write` against a customer
  // who chose push-only — exactly the thing the mode exists to prevent.
  const chosen = args.modes.find((mode) => mode.id === args.requestedMode);
  if (!chosen) return { error: "invalid-mode" };
  return { mode: chosen.id, scopes: chosen.scopes };
}

export type XeroConnection = {
  id: string;
  authEventId?: string;
  tenantId: string;
  tenantName?: string | null;
};

/** The `authentication_event_id` claim of a Xero access token (a JWT), or null. */
export function xeroAuthEventId(accessToken: string): string | null {
  const payload = accessToken.split(".")[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    return typeof claims?.authentication_event_id === "string"
      ? claims.authentication_event_id
      : null;
  } catch {
    return null;
  }
}

/**
 * The organisation the user picked in this authorisation: the connection made
 * by this auth event. Earlier connections stay listed, so the first entry is
 * not necessarily the one just chosen.
 */
export function pickXeroConnection(
  connections: ReadonlyArray<XeroConnection>,
  authEventId: string | null
): XeroConnection | null {
  const fromThisAuth = authEventId
    ? connections.find((c) => c.authEventId === authEventId)
    : undefined;
  return fromThisAuth ?? connections[0] ?? null;
}
