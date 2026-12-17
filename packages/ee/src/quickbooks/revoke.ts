// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { z } from "zod";

/** Intuit's endpoint that ends a grant: its access and refresh tokens both. */
const INTUIT_REVOKE_URL =
  "https://developer.api.intuit.com/v2/oauth2/tokens/revoke";

/** The one part of a stored grant a revoke needs. */
const StoredGrantSchema = z.object({
  credentials: z.object({ refreshToken: z.string().min(1) })
});

/**
 * The revoke request for a stored grant, or null when there is nothing to
 * revoke. Revoking the refresh token ends the whole grant.
 *
 * @param metadata - The integration's metadata with its vaulted secrets
 * resolved (`resolveIntegrationSecrets`).
 */
export function intuitRevokeRequest(args: {
  metadata: unknown;
  clientId: string | undefined;
  clientSecret: string | undefined;
}): { url: string; init: RequestInit } | null {
  const grant = StoredGrantSchema.safeParse(args.metadata);
  if (!grant.success || !args.clientId || !args.clientSecret) return null;
  const token = grant.data.credentials.refreshToken;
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
