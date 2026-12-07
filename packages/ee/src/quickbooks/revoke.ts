// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/** Intuit's endpoint that ends a grant: its access and refresh tokens both. */
const INTUIT_REVOKE_URL =
  "https://developer.api.intuit.com/v2/oauth2/tokens/revoke";

/**
 * The revoke request for a stored grant, or null when there is nothing to
 * revoke. Revoking the refresh token ends the whole grant.
 */
export function intuitRevokeRequest(args: {
  metadata: unknown;
  clientId: string | undefined;
  clientSecret: string | undefined;
}): { url: string; init: RequestInit } | null {
  const credentials = (
    args.metadata as { credentials?: { refreshToken?: unknown } } | null
  )?.credentials;
  const token =
    typeof credentials?.refreshToken === "string"
      ? credentials.refreshToken
      : null;
  if (!token || !args.clientId || !args.clientSecret) return null;
  return {
    url: INTUIT_REVOKE_URL,
    init: {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Basic ${Buffer.from(`${args.clientId}:${args.clientSecret}`).toString("base64")}`
      },
      body: JSON.stringify({ token })
    }
  };
}
