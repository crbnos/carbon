// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import http from "node:http";
import https from "node:https";
import {
  guardedLookup,
  installAllowList,
  NOT_FOUND,
  type PrivateAllowList,
  resolveOutboundHost
} from "@carbon/lib/private-address.server";
import { Agent } from "undici";

export type UrlVerdict = { ok: true; url: URL } | { ok: false; reason: string };

const NOT_A_URL = "That is not a valid web address.";
const NOT_HTTPS = "Only https addresses are allowed.";
const NOT_HTTP = "Only http and https addresses are allowed.";
const HAS_CREDENTIALS =
  "Remove the username and password from the address; use a header instead.";

/** Resolves the hostname first: a public name can still point inward. */
export async function checkOutboundUrl(
  raw: string,
  allow: PrivateAllowList = installAllowList
): Promise<UrlVerdict> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: NOT_A_URL };
  }

  if (url.protocol !== "https:") return { ok: false, reason: NOT_HTTPS };
  if (url.hostname.length === 0) return { ok: false, reason: NOT_A_URL };
  // Credentials in the URL are sent as basic auth on every redirect-free hop and
  // are invisible in the builder, so they cannot be reviewed or redacted.
  if (url.username.length > 0 || url.password.length > 0) {
    return { ok: false, reason: HAS_CREDENTIALS };
  }

  return checkResolvedHost(url, allow);
}

/**
 * A webhook verdict also says whether a refusal is worth another attempt: a
 * lookup can fail for a moment, a private address does not stop being one.
 */
export type WebhookUrlVerdict =
  | { ok: true; url: URL }
  | { ok: false; reason: string; retryable: boolean };

/**
 * The guard for an event webhook (Settings → Webhooks). Looser than
 * `checkOutboundUrl` on two points, because those webhooks predate the guard and
 * their contract never forbade either: http is allowed, and so are credentials in
 * the URL (the person who typed them sees them in settings). The private-network
 * check is the same.
 */
export async function checkWebhookUrl(
  raw: string,
  allow: PrivateAllowList = installAllowList
): Promise<WebhookUrlVerdict> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: NOT_A_URL, retryable: false };
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, reason: NOT_HTTP, retryable: false };
  }
  if (url.hostname.length === 0) {
    return { ok: false, reason: NOT_A_URL, retryable: false };
  }

  const verdict = await checkResolvedHost(url, allow);
  if (verdict.ok) return verdict;
  return { ...verdict, retryable: verdict.reason === NOT_FOUND };
}

async function checkResolvedHost(
  url: URL,
  allow: PrivateAllowList
): Promise<UrlVerdict> {
  const resolved = await resolveOutboundHost(url.hostname, allow);
  return resolved.ok ? { ok: true, url } : resolved;
}

/** Hand to `fetch` as `dispatcher`. This, not `checkOutboundUrl`, is the enforcement. */
export const outboundDispatcher = new Agent({
  connect: { lookup: guardedLookup }
});

/**
 * The same guard for node's http client (axios), as `httpAgent` / `httpsAgent`.
 * As with the dispatcher, a literal IP skips the lookup, so `checkWebhookUrl`
 * must still run first.
 */
export const outboundHttpAgent = new http.Agent({ lookup: guardedLookup });
export const outboundHttpsAgent = new https.Agent({ lookup: guardedLookup });
