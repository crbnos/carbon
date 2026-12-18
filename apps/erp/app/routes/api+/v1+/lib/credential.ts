// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** A request's credential, by the scheme that verifies it. */
export type RequestCredential =
  | { scheme: "apiKey"; key: string }
  | { scheme: "oauth"; token: string };

/**
 * What a v1 request authenticates with. An API key (`crbn_…`) comes as the
 * bearer token or the `carbon-key` header; a user's OAuth access token only as
 * the bearer token. Null when neither is sent.
 */
export function requestCredential(headers: Headers): RequestCredential | null {
  const authorization = headers.get("authorization") ?? "";
  const bearer = /^bearer\s+/i.test(authorization)
    ? authorization.replace(/^bearer\s+/i, "").trim()
    : "";
  const carbonKey = headers.get("carbon-key")?.trim();
  const raw = carbonKey || bearer;
  if (!raw) return null;
  if (carbonKey || raw.startsWith("crbn_"))
    return { scheme: "apiKey", key: raw };
  return { scheme: "oauth", token: raw };
}
