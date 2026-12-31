// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import dns from "node:dns";
import {
  canonicalAddress,
  createGuardedLookup,
  guardedLookup,
  parsePrivateAllowList
} from "@carbon/lib/private-address.server";
import { fetch } from "undici";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkOutboundUrl,
  checkWebhookUrl,
  outboundDispatcher
} from "./url-guard";

/** Stubbed so no test performs real DNS. */
function resolvesTo(...addresses: { address: string; family: number }[]) {
  return vi.spyOn(dns.promises, "lookup").mockResolvedValue(addresses as never);
}

afterEach(() => {
  vi.restoreAllMocks();
});

const PRIVATE =
  "That address is inside a private network. A self-hosted install can allow it in WEBHOOK_ALLOWED_PRIVATE_ADDRESSES.";
const NEVER =
  "Carbon never calls that address: it is link-local, cloud metadata or reserved.";
const v4 = (address: string) => ({ address, family: 4 });
const v6 = (address: string) => ({ address, family: 6 });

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
    ["http://127.0.0.1:8080/admin", "127.0.0.1", PRIVATE],
    ["http://169.254.169.254/latest/meta-data/", "169.254.169.254", NEVER],
    ["https://hooks.example.com", "192.168.1.10", PRIVATE]
  ])("refuses %s when it resolves to %s", async (url, address, reason) => {
    resolvesTo(v4(address));
    expect(await checkWebhookUrl(url)).toEqual({
      ok: false,
      reason,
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
    expect(err?.message).toMatch(/private network|never calls/);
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

describe("parsePrivateAllowList", () => {
  const allow = parsePrivateAllowList(
    " 10.20.0.0/16 , 192.168.1.50,fd12:3456::/48, MES.Plant.Local. ,,"
  );

  it.each([
    ["10.20.4.7", "ipv4", true],
    ["10.21.0.1", "ipv4", false],
    ["192.168.1.50", "ipv4", true],
    ["192.168.1.51", "ipv4", false],
    ["fd12:3456::9", "ipv6", true],
    ["fd12:3457::9", "ipv6", false]
  ] as const)("matches %s by address: %s", (address, type, expected) => {
    expect(allow.subnets.check(address, type)).toBe(expected);
  });

  it("keeps host names lowercased, without the trailing dot", () => {
    expect([...allow.hosts]).toEqual(["mes.plant.local"]);
  });

  it.each([
    "10.0.0.0/33",
    "300.1.1.1",
    "*.plant.local",
    "http://mes.plant.local",
    "mes plant",
    "0x7f.1"
  ])("drops the malformed entry %s, so it allows nothing", (entry) => {
    const parsed = parsePrivateAllowList(entry);
    expect(parsed.hosts.size).toBe(0);
    expect(parsed.subnets.rules).toEqual([]);
  });

  it("allows nothing when unset", () => {
    const parsed = parsePrivateAllowList(undefined);
    expect(parsed.hosts.size).toBe(0);
    expect(parsed.subnets.rules).toEqual([]);
  });
});

describe("an IPv6-only allow-list", () => {
  const allow = parsePrivateAllowList("::/0");

  it.each(["127.0.0.1", "10.0.0.1", "192.168.1.1"])(
    "does not open the IPv4 address %s",
    (address) => {
      expect(allow.subnets.check(address, "ipv4")).toBe(false);
    }
  );

  it("still refuses a private IPv4 URL", async () => {
    resolvesTo(v4("10.0.0.1"));
    expect(await checkWebhookUrl("http://10.0.0.1/hook", allow)).toEqual({
      ok: false,
      reason: PRIVATE,
      retryable: false
    });
  });
});

describe("the guard with an allow-list", () => {
  const allow = parsePrivateAllowList(
    "10.20.0.0/16,127.0.0.1,mes.plant.local,169.254.0.0/16,fd00::/8"
  );

  it("accepts a private address inside a listed range", async () => {
    resolvesTo(v4("10.20.0.5"));
    expect(await checkWebhookUrl("http://10.20.0.5/hook", allow)).toEqual({
      ok: true,
      url: new URL("http://10.20.0.5/hook")
    });
  });

  it("still refuses a private address outside every listed range", async () => {
    resolvesTo(v4("10.30.0.5"));
    expect(await checkWebhookUrl("http://10.30.0.5/hook", allow)).toEqual({
      ok: false,
      reason: PRIVATE,
      retryable: false
    });
  });

  it("accepts any private address a listed host name resolves to", async () => {
    resolvesTo(v4("192.168.7.7"));
    expect(
      (await checkWebhookUrl("https://MES.plant.local/events", allow)).ok
    ).toBe(true);
  });

  it("refuses loopback for a listed host name; only an address entry opens it", async () => {
    resolvesTo(v4("127.0.0.2"));
    expect(await checkWebhookUrl("http://mes.plant.local", allow)).toEqual({
      ok: false,
      reason: PRIVATE,
      retryable: false
    });
    resolvesTo(v4("127.0.0.1"));
    expect((await checkWebhookUrl("http://localhost:9000", allow)).ok).toBe(
      true
    );
  });

  it.each([
    ["169.254.169.254", v4("169.254.169.254")],
    ["the EC2 IPv6 metadata address", v6("fd00:ec2::254")],
    ["the Google Cloud IPv6 metadata address", v6("fd20:ce::254")],
    ["the Oracle Cloud IPv6 metadata address", v6("fd00:c1::a9fe:a9fe")],
    ["mapped metadata", v6("::ffff:169.254.169.254")]
  ])("refuses %s even when a listed range covers it", async (_, resolved) => {
    resolvesTo(resolved);
    expect(await checkWebhookUrl("http://mes.plant.local", allow)).toEqual({
      ok: false,
      reason: NEVER,
      retryable: false
    });
  });

  it("refuses a listed name when any of its addresses is not allowed", async () => {
    resolvesTo(v4("10.20.0.5"), v4("169.254.169.254"));
    expect((await checkWebhookUrl("http://10.20.0.5", allow)).ok).toBe(false);
  });

  it("matches an international host name entry to the URL's punycode host", async () => {
    resolvesTo(v4("192.168.7.7"));
    expect(
      (
        await checkWebhookUrl(
          "http://mës.local/hook",
          parsePrivateAllowList("MËS.local")
        )
      ).ok
    ).toBe(true);
  });

  it("applies to workflow URL calls too", async () => {
    resolvesTo(v4("10.20.0.5"));
    expect((await checkOutboundUrl("https://mes.plant.local", allow)).ok).toBe(
      true
    );
  });
});

// The allow-list must hold at connect time too, or a listed name could rebind.
describe("the guarded lookup with an allow-list", () => {
  const allowed = createGuardedLookup(parsePrivateAllowList("10.20.0.0/16"));

  function lookupWith(host: string): Promise<Error | null> {
    return new Promise((resolve) => {
      allowed(host, {}, (err) => resolve(err));
    });
  }

  it("dials a private address inside a listed range", async () => {
    lookupResolvesTo(v4("10.20.0.5"));
    expect(await lookupWith("mes.example.com")).toBeNull();
  });

  it("refuses a name that rebinds outside the listed range", async () => {
    lookupResolvesTo(v4("10.99.0.1"));
    expect((await lookupWith("mes.example.com"))?.message).toBe(PRIVATE);
  });

  it("refuses the metadata address whatever is listed", async () => {
    const wide = createGuardedLookup(parsePrivateAllowList("0.0.0.0/0"));
    lookupResolvesTo(v4("169.254.169.254"));
    const err = await new Promise<Error | null>((resolve) =>
      wide("mes.example.com", {}, (e) => resolve(e))
    );
    expect(err?.message).toBe(NEVER);
  });
});

// Every IPv6 spelling of an IPv4 host reaches that host, so it is judged as it.
describe("IPv4 carried in IPv6", () => {
  const tenDotOne = [
    "::ffff:10.0.0.1",
    "::ffff:a00:1",
    "::ffff:0a00:0001",
    "0:0:0:0:0:ffff:a00:1",
    "::ffff:0:a00:1",
    "::a00:1",
    "::10.0.0.1",
    "64:ff9b::a00:1",
    "64:ff9b::10.0.0.1"
  ];

  it.each(tenDotOne)("reads %s as 10.0.0.1", (address) => {
    expect(canonicalAddress(address)).toEqual({
      address: "10.0.0.1",
      family: 4
    });
  });

  it.each([
    ["::1", "::1", 6],
    ["fd12:3456::9", "fd12:3456::9", 6],
    ["2001:db8::a00:1", "2001:db8::a00:1", 6],
    ["10.0.0.1", "10.0.0.1", 4]
  ])("leaves %s as it is", (input, address, family) => {
    expect(canonicalAddress(input)).toEqual({ address, family });
  });

  it.each(tenDotOne)("refuses %s by default", async (address) => {
    resolvesTo(v6(address));
    expect(await checkWebhookUrl("http://mes.example.com")).toEqual({
      ok: false,
      reason: PRIVATE,
      retryable: false
    });
  });

  it.each(tenDotOne)("refuses %s at connect time", async (address) => {
    lookupResolvesTo(v6(address));
    const { err } = await lookup();
    expect(err?.message).toBe(PRIVATE);
  });

  it.each(tenDotOne)(
    "accepts %s only when its IPv4 range is listed",
    async (address) => {
      resolvesTo(v6(address));
      const listed = parsePrivateAllowList("10.0.0.0/8");
      expect((await checkWebhookUrl("http://mes.example.com", listed)).ok).toBe(
        true
      );
      const other = parsePrivateAllowList("10.9.0.0/16");
      expect((await checkWebhookUrl("http://mes.example.com", other)).ok).toBe(
        false
      );
    }
  );

  it.each(["::ffff:a9fe:a9fe", "::a9fe:a9fe", "64:ff9b::169.254.169.254"])(
    "refuses the metadata address written as %s, whatever is listed",
    async (address) => {
      resolvesTo(v6(address));
      const everything = parsePrivateAllowList("0.0.0.0/0,::/0");
      expect(
        await checkWebhookUrl("http://mes.example.com", everything)
      ).toEqual({ ok: false, reason: NEVER, retryable: false });
    }
  );

  it("accepts a public IPv4 host written as IPv6", async () => {
    resolvesTo(v6("::ffff:5db8:d822"));
    expect((await checkWebhookUrl("http://hooks.example.com")).ok).toBe(true);
  });

  // A literal skips the connect-time lookup, so the pre-check must judge it.
  it("refuses a literal hex-mapped IPv6 host in the URL", async () => {
    expect(await checkWebhookUrl("http://[::ffff:10.0.0.1]/hook")).toEqual({
      ok: false,
      reason: PRIVATE,
      retryable: false
    });
  });
});
