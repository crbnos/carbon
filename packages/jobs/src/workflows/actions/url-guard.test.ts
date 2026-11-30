// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { fetch } from "undici";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkOutboundUrl,
  checkWebhookUrl,
  guardedLookup,
  outboundDispatcher,
  outboundHttpAgent,
  outboundHttpsAgent
} from "./url-guard";

/** Stubbed so no test performs real DNS. */
function resolvesTo(...addresses: { address: string; family: number }[]) {
  return vi.spyOn(dns.promises, "lookup").mockResolvedValue(addresses as never);
}

afterEach(() => {
  vi.restoreAllMocks();
});

const PRIVATE = "That address is inside a private network.";
const v4 = (address: string) => ({ address, family: 4 });
const v6 = (address: string) => ({ address, family: 6 });

describe("checkOutboundUrl", () => {
  it.each([
    ["a public address", v4("93.184.216.34")],
    ["the address below carrier-grade NAT", v4("100.63.255.255")],
    ["the address above carrier-grade NAT", v4("100.128.0.1")],
    ["the address below the benchmarking range", v4("198.17.0.1")],
    ["the address above the benchmarking range", v4("198.20.0.1")],
    ["the address below the 172 private range", v4("172.15.0.1")],
    ["the address above the 172 private range", v4("172.32.0.1")],
    ["a public IPv6 address", v6("2606:2800:220:1::1")]
  ])("accepts a name that resolves to %s", async (_, address) => {
    resolvesTo(address);
    expect(await checkOutboundUrl("https://example.com/hook")).toEqual({
      ok: true,
      url: new URL("https://example.com/hook")
    });
  });

  it.each([
    ["this host", [v4("0.0.0.0")]],
    ["loopback", [v4("127.0.0.1")]],
    ["the 10 private range", [v4("10.0.0.5")]],
    ["the 172 private range", [v4("172.16.0.1")]],
    ["the 192.168 private range", [v4("192.168.1.9")]],
    ["the cloud metadata address", [v4("169.254.169.254")]],
    ["carrier-grade NAT (100.64.0.0/10)", [v4("100.100.0.1")]],
    ["the benchmarking range (198.18.0.0/15)", [v4("198.19.100.1")]],
    ["multicast", [v4("224.0.0.1")]],
    ["IPv6 loopback", [v6("::1")]],
    ["IPv6 unique-local", [v6("fd00::1")]],
    ["IPv6 link-local", [v6("fe80::1")]],
    ["a private address mapped into IPv6", [v6("::ffff:127.0.0.1")]],
    ["a public and a private one", [v4("93.184.216.34"), v4("192.168.1.9")]]
  ])("refuses a name that resolves to %s", async (_, addresses) => {
    resolvesTo(...addresses);
    expect(await checkOutboundUrl("https://example.com/hook")).toEqual({
      ok: false,
      reason: PRIVATE
    });
  });

  it.each([
    ["not a url", "That is not a valid web address."],
    ["http://example.com", "Only https addresses are allowed."],
    [
      "https://user:pass@example.com/hook",
      "Remove the username and password from the address; use a header instead."
    ],
    [
      "https://user@example.com",
      "Remove the username and password from the address; use a header instead."
    ]
  ])("refuses %s", async (url, reason) => {
    resolvesTo(v4("93.184.216.34"));
    expect(await checkOutboundUrl(url)).toEqual({ ok: false, reason });
  });

  it("refuses a name that does not resolve", async () => {
    vi.spyOn(dns.promises, "lookup").mockRejectedValue(new Error("ENOTFOUND"));
    expect(await checkOutboundUrl("https://nowhere.example.com")).toEqual({
      ok: false,
      reason: "That address could not be found."
    });
  });
});

/** The callback form, since `guardedLookup` uses `dns.lookup` not `dns.promises`. */
function lookupResolvesTo(...addresses: { address: string; family: number }[]) {
  return vi.spyOn(dns, "lookup").mockImplementation(((
    _host: string,
    _opts: unknown,
    cb: unknown
  ) => {
    (cb as (e: null, a: unknown) => void)(null, addresses);
  }) as never);
}

function lookup(
  options: dns.LookupOptions = {}
): Promise<{ err: Error | null; address: unknown; family?: number }> {
  return new Promise((resolve) => {
    guardedLookup("host.example.com", options, (err, address, family) =>
      resolve({ err, address, family })
    );
  });
}

describe("checkWebhookUrl", () => {
  it("accepts http, which event webhooks have always allowed", async () => {
    resolvesTo({ address: "93.184.216.34", family: 4 });
    expect(await checkWebhookUrl("http://example.com/hook")).toEqual({
      ok: true,
      url: new URL("http://example.com/hook")
    });
  });

  it("accepts credentials in the address", async () => {
    resolvesTo({ address: "93.184.216.34", family: 4 });
    expect((await checkWebhookUrl("https://u:p@example.com/hook")).ok).toBe(
      true
    );
  });

  it("refuses a scheme other than http or https", async () => {
    expect(await checkWebhookUrl("ftp://example.com/hook")).toEqual({
      ok: false,
      reason: "Only http and https addresses are allowed.",
      retryable: false
    });
  });

  it.each([
    ["http://127.0.0.1:8080/admin", "127.0.0.1"],
    ["http://169.254.169.254/latest/meta-data/", "169.254.169.254"],
    ["https://hooks.example.com", "192.168.1.10"]
  ])("refuses %s when it resolves to %s", async (url, address) => {
    resolvesTo(v4(address));
    expect(await checkWebhookUrl(url)).toEqual({
      ok: false,
      reason: PRIVATE,
      retryable: false
    });
  });

  it("marks a failed lookup retryable, since DNS can recover", async () => {
    vi.spyOn(dns.promises, "lookup").mockRejectedValue(new Error("EAI_AGAIN"));
    expect(await checkWebhookUrl("https://hooks.example.com")).toEqual({
      ok: false,
      reason: "That address could not be found.",
      retryable: true
    });
  });
});

describe("guardedLookup", () => {
  it("passes a public address through as a single answer", async () => {
    lookupResolvesTo({ address: "93.184.216.34", family: 4 });
    expect(await lookup()).toEqual({
      err: null,
      address: "93.184.216.34",
      family: 4
    });
  });

  it("passes the whole list through when the socket asked for all", async () => {
    lookupResolvesTo(
      { address: "93.184.216.34", family: 4 },
      { address: "93.184.216.35", family: 4 }
    );
    const { err, address } = await lookup({ all: true });
    expect(err).toBeNull();
    expect(address).toEqual([
      { address: "93.184.216.34", family: 4 },
      { address: "93.184.216.35", family: 4 }
    ]);
  });

  it.each([
    ["the only address", [v4("169.254.169.254")]],
    ["the second address", [v4("93.184.216.34"), v4("10.0.0.5")]]
  ])("refuses when %s is private", async (_, addresses) => {
    lookupResolvesTo(...addresses);
    const { err } = await lookup({ all: true });
    expect(err?.message).toBe(PRIVATE);
  });

  it("refuses an empty answer", async () => {
    lookupResolvesTo();
    const { err } = await lookup();
    expect(err?.message).toBe("That address could not be found.");
  });

  it("hands back the resolver's own failure", async () => {
    vi.spyOn(dns, "lookup").mockImplementation(((
      _host: string,
      _opts: unknown,
      cb: unknown
    ) => {
      (cb as (e: Error) => void)(new Error("ENOTFOUND"));
    }) as never);
    const { err } = await lookup();
    expect(err?.message).toBe("ENOTFOUND");
  });
});

// A name that answered a public address to the check, and a private one to the
// socket.
describe("the guarded agents", () => {
  it("open no connection to a private address through fetch", async () => {
    lookupResolvesTo(v4("127.0.0.1"));
    const error = await fetch("http://rebind.example.com", {
      dispatcher: outboundDispatcher
    }).catch((caught: Error) => caught);
    expect((error as Error).cause).toMatchObject({ message: PRIVATE });
  });

  it.each([
    ["http", http, outboundHttpAgent],
    ["https", https, outboundHttpsAgent]
  ] as const)(
    "open none through node's %s client",
    async (scheme, client, agent) => {
      lookupResolvesTo(v4("127.0.0.1"));
      const error = await new Promise<Error>((resolve) => {
        client
          .get(`${scheme}://rebind.example.com`, { agent })
          .on("error", resolve);
      });
      expect(error.message).toBe(PRIVATE);
    }
  );
});
