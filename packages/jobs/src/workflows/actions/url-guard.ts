// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import {
  allowedPrivateAddressEntries,
  CarbonEdition,
  normalizePrivateAddressEntry,
  WEBHOOK_ALLOWED_PRIVATE_ADDRESSES
} from "@carbon/env";
import { Edition } from "@carbon/utils/types";
import { Agent } from "undici";

export type UrlVerdict = { ok: true; url: URL } | { ok: false; reason: string };

const NOT_A_URL = "That is not a valid web address.";
const NOT_HTTPS = "Only https addresses are allowed.";
const NOT_HTTP = "Only http and https addresses are allowed.";
const NOT_FOUND = "That address could not be found.";
const PRIVATE = "That address is inside a private network.";
const PRIVATE_SELF_HOSTED = `${PRIVATE} A self-hosted install can allow it in WEBHOOK_ALLOWED_PRIVATE_ADDRESSES.`;
const NEVER_ALLOWED =
  "Carbon never calls that address: it is link-local, cloud metadata or reserved.";
const HAS_CREDENTIALS =
  "Remove the username and password from the address; use a header instead.";

function isPrivateV4(address: string): boolean {
  const parts = address.split(".").map(Number);
  const [a, b] = parts;
  if (parts.length !== 4 || a === undefined || b === undefined) return true;
  if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  if (a === 0 || a === 127) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  // Covers the cloud metadata address 169.254.169.254 along with all link-local.
  if (a === 169 && b === 254) return true;
  // 100.64.0.0/10 carrier-grade NAT: routable inside a provider network, and the
  // range some container platforms hand out.
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 198.18.0.0/15 benchmarking, reserved and never legitimately reachable.
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateV6(address: string): boolean {
  const lower = address.toLowerCase();
  if (lower === "::" || lower === "::1") return true;
  const head = lower.split(":")[0] ?? "";
  const prefix = Number.parseInt(head.padStart(4, "0").slice(0, 2), 16);
  if (Number.isNaN(prefix)) return true;
  // fc00::/7 unique-local, fe80::/10 link-local.
  if (prefix >= 0xfc && prefix <= 0xfd) return true;
  if (prefix >= 0xfe && prefix <= 0xfe) return true;
  return false;
}

function isPrivate(address: string, family: number): boolean {
  return family === 4 ? isPrivateV4(address) : isPrivateV6(address);
}

/** The eight 16-bit groups of an IPv6 address, or null when it is not one. */
function ipv6Groups(address: string): number[] | null {
  const plain = address.split("%")[0] ?? "";
  if (!net.isIPv6(plain)) return null;
  // A dotted tail (::ffff:10.0.0.1) is the last two groups written as IPv4.
  const lastColon = plain.lastIndexOf(":");
  const tail = plain.slice(lastColon + 1);
  let text = plain;
  if (net.isIPv4(tail)) {
    const [a = 0, b = 0, c = 0, d = 0] = tail.split(".").map(Number);
    text = `${plain.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = "", rest] = text.split("::");
  const parse = (part: string) =>
    part === ""
      ? []
      : part.split(":").map((group) => Number.parseInt(group, 16));
  const front = parse(head);
  const back = rest === undefined ? [] : parse(rest);
  const zeros = new Array<number>(8 - front.length - back.length).fill(0);
  return [...front, ...zeros, ...back];
}

/**
 * The address to judge: an IPv6 address that carries an IPv4 one is that IPv4
 * address, however it is written. Mapped (`::ffff:0:0/96`), translated
 * (`::ffff:0:0:0/96`), compatible (`::/96`, all but `::1`) and NAT64
 * (`64:ff9b::/96`) all reach the IPv4 host they wrap.
 */
export function canonicalAddress(address: string): {
  address: string;
  family: 4 | 6;
} {
  if (net.isIPv4(address)) return { address, family: 4 };
  const groups = ipv6Groups(address);
  if (groups === null) return { address, family: 6 };
  const [g0, g1, g2, g3, g4, g5, g6 = 0, g7 = 0] = groups;
  const zeroHead = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0;
  const embedsV4 =
    (zeroHead && g4 === 0 && g5 === 0xffff) ||
    (zeroHead && g4 === 0xffff && g5 === 0) ||
    (zeroHead && g4 === 0 && g5 === 0 && !(g6 === 0 && g7 === 1)) ||
    (g0 === 0x64 &&
      g1 === 0xff9b &&
      g2 === 0 &&
      g3 === 0 &&
      g4 === 0 &&
      g5 === 0);
  if (!embedsV4) return { address, family: 6 };
  return {
    address: [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff].join("."),
    family: 4
  };
}

function ipType(address: string): "ipv4" | "ipv6" {
  return net.isIPv4(address) ? "ipv4" : "ipv6";
}

// Private addresses no allow-list entry opens: they reach the host's own
// credentials (cloud metadata) or are not a destination at all.
const NEVER = new net.BlockList();
NEVER.addSubnet("0.0.0.0", 8, "ipv4");
NEVER.addSubnet("169.254.0.0", 16, "ipv4");
NEVER.addAddress("100.100.100.200", "ipv4");
NEVER.addSubnet("224.0.0.0", 3, "ipv4");
NEVER.addAddress("::", "ipv6");
NEVER.addSubnet("fe80::", 10, "ipv6");
NEVER.addAddress("fd00:ec2::254", "ipv6");
NEVER.addAddress("fd20:ce::254", "ipv6");
NEVER.addAddress("fd00:c1::a9fe:a9fe", "ipv6");

const LOOPBACK = new net.BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

/**
 * The private addresses an install lets outbound calls reach: IP addresses and
 * CIDR ranges by address, host names by the URL's own host.
 */
export type PrivateAllowList = {
  subnets: {
    check(address: string, type: "ipv4" | "ipv6"): boolean;
    readonly rules: string[];
  };
  hosts: ReadonlySet<string>;
};

function normalizeHost(host: string): string {
  return host
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
}

/**
 * Parse `WEBHOOK_ALLOWED_PRIVATE_ADDRESSES`. A malformed entry allows nothing;
 * the startup report names it (`@carbon/env` schema).
 */
export function parsePrivateAllowList(
  raw: string | undefined
): PrivateAllowList {
  // One list per family: a BlockList matches IPv4 addresses against IPv6
  // ranges, so `::/0` alone would open every private IPv4 address.
  const byFamily = { ipv4: new net.BlockList(), ipv6: new net.BlockList() };
  const hosts = new Set<string>();
  for (const entry of allowedPrivateAddressEntries(raw)) {
    const normalized = normalizePrivateAddressEntry(entry);
    if (normalized === null) continue;
    const [address = "", prefix] = normalized.split("/");
    if (net.isIP(address) === 0) {
      hosts.add(normalized);
      continue;
    }
    const type = ipType(address);
    if (prefix === undefined) byFamily[type].addAddress(address, type);
    else byFamily[type].addSubnet(address, Number(prefix), type);
  }
  const subnets: PrivateAllowList["subnets"] = {
    check: (address, type) => byFamily[type].check(address, type),
    get rules() {
      return [...byFamily.ipv4.rules, ...byFamily.ipv6.rules];
    }
  };
  return { subnets, hosts };
}

const isCloud = CarbonEdition === Edition.Cloud;

// Cloud ignores the variable: no tenant of a shared install may reach its network.
const installAllowList = parsePrivateAllowList(
  isCloud ? undefined : WEBHOOK_ALLOWED_PRIVATE_ADDRESSES
);

/**
 * Why a resolved address may not be dialled, or null when it may. A host name
 * entry opens every private address that name resolves to except loopback,
 * which only an IP or CIDR entry opens.
 */
function refusalFor(
  resolved: string,
  hostname: string,
  allow: PrivateAllowList
): string | null {
  const { address, family } = canonicalAddress(resolved);
  if (!isPrivate(address, family)) return null;
  const type = ipType(address);
  if (NEVER.check(address, type)) return NEVER_ALLOWED;
  if (allow.subnets.check(address, type)) return null;
  if (
    allow.hosts.has(normalizeHost(hostname)) &&
    !LOOPBACK.check(address, type)
  ) {
    return null;
  }
  return isCloud ? PRIVATE : PRIVATE_SELF_HOSTED;
}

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
  let addresses: { address: string; family: number }[];
  try {
    // A literal IPv6 host keeps its brackets in `url.hostname`; the resolver wants it bare.
    addresses = await dns.promises.lookup(
      url.hostname.replace(/^\[|\]$/g, ""),
      {
        all: true
      }
    );
  } catch {
    return { ok: false, reason: NOT_FOUND };
  }
  if (addresses.length === 0) return { ok: false, reason: NOT_FOUND };

  // Every address, not the first: a name can resolve to both public and private.
  for (const { address } of addresses) {
    const reason = refusalFor(address, url.hostname, allow);
    if (reason !== null) return { ok: false, reason };
  }

  return { ok: true, url };
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | dns.LookupAddress[],
  family?: number
) => void;

/**
 * The lookup the socket itself performs, so the address we approve is the address
 * we dial. `checkOutboundUrl` alone cannot promise that: its answer and `fetch`'s
 * are two separate resolutions, and whoever owns the name controls both.
 */
export function createGuardedLookup(allow: PrivateAllowList) {
  return function guardedLookup(
    hostname: string,
    options: dns.LookupOptions,
    callback: LookupCallback
  ): void {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, "");
      if (addresses.length === 0) {
        return callback(new Error(NOT_FOUND), "");
      }
      for (const { address } of addresses) {
        const reason = refusalFor(address, hostname, allow);
        if (reason !== null) return callback(new Error(reason), "");
      }
      if (options.all === true) return callback(null, addresses);
      const [first] = addresses;
      if (first === undefined) return callback(new Error(NOT_FOUND), "");
      callback(null, first.address, first.family);
    });
  };
}

/** `createGuardedLookup` with this install's allow-list. */
export const guardedLookup = createGuardedLookup(installAllowList);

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
