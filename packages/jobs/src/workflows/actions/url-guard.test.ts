// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import dns from "node:dns";
import { fetch } from "undici";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkOutboundUrl,
  checkWebhookUrl,
  guardedLookup,
  outboundDispatcher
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

describe("checkOutboundUrl", () => {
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
});
