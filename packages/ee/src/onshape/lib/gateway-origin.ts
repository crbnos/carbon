// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/**
 * The origins `frame-ancestors` takes from `INTEGRATIONS_GATEWAY_ORIGINS`, a
 * space-separated list: each valid entry once, in order, and the entries that
 * are not an origin, for the caller to log.
 */
export function parseGatewayOrigins(value: string | null | undefined): {
  origins: string[];
  invalid: string[];
} {
  const origins: string[] = [];
  const invalid: string[] = [];
  for (const entry of (value ?? "").split(/\s+/).filter(Boolean)) {
    const origin = parseGatewayOrigin(entry);
    if (!origin) invalid.push(entry);
    else if (!origins.includes(origin)) origins.push(origin);
  }
  return { origins, invalid };
}

/**
 * One `frame-ancestors` source: an http or https scheme and a host, with a
 * port when it has one. A value with a path, query, fragment or credentials is
 * null; a trailing slash is allowed.
 */
export function parseGatewayOrigin(
  value: string | null | undefined
): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== "/" || value.endsWith("?") || value.endsWith("#")) {
    return null;
  }
  return url.origin;
}
