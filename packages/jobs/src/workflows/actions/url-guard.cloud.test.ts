// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"cloud","WEBHOOK_ALLOWED_PRIVATE_ADDRESSES":"10.20.0.0/16"}
import dns from "node:dns";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkWebhookUrl } from "./url-guard";

afterEach(() => {
  vi.restoreAllMocks();
});

// A tenant of a shared install must never reach that install's network.
describe("Carbon Cloud", () => {
  it("ignores WEBHOOK_ALLOWED_PRIVATE_ADDRESSES and names no variable a tenant cannot set", async () => {
    vi.spyOn(dns.promises, "lookup").mockResolvedValue([
      { address: "10.20.0.5", family: 4 }
    ] as never);
    expect(await checkWebhookUrl("http://mes.example.com/hook")).toEqual({
      ok: false,
      reason: "That address is inside a private network.",
      retryable: false
    });
  });
});
