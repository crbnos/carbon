// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"WEBHOOK_ALLOWED_PRIVATE_ADDRESSES":"10.20.0.0/16,mes.plant.local"}
import dns from "node:dns";
import { guardedLookup } from "@carbon/lib/private-address.server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkWebhookUrl } from "./url-guard";

function resolvesTo(address: string) {
  vi.spyOn(dns.promises, "lookup").mockResolvedValue([
    { address, family: 4 }
  ] as never);
}

afterEach(() => {
  vi.restoreAllMocks();
});

// The install-level allow-list reaches both layers of the guard.
describe("WEBHOOK_ALLOWED_PRIVATE_ADDRESSES on a self-hosted install", () => {
  it("opens the listed range to webhook delivery", async () => {
    resolvesTo("10.20.0.5");
    expect((await checkWebhookUrl("http://mes.example.com/hook")).ok).toBe(
      true
    );
  });

  it("opens the listed range at connect time", async () => {
    vi.spyOn(dns, "lookup").mockImplementation(((
      _host: string,
      _opts: unknown,
      cb: (e: null, a: unknown) => void
    ) => cb(null, [{ address: "10.20.0.5", family: 4 }])) as never);
    const err = await new Promise((resolve) =>
      guardedLookup("mes.plant.local", {}, (e) => resolve(e))
    );
    expect(err).toBeNull();
  });

  it("keeps every other private address closed", async () => {
    resolvesTo("192.168.1.10");
    expect(await checkWebhookUrl("http://printer.example.com")).toEqual({
      ok: false,
      reason:
        "That address is inside a private network. A self-hosted install can allow it in WEBHOOK_ALLOWED_PRIVATE_ADDRESSES.",
      retryable: false
    });
  });
});
