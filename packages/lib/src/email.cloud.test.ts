// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import dns from "node:dns";
import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startSmtp } from "./smtp-test-fixture";

// The edition is read once, at import.
async function load(edition: string) {
  vi.resetModules();
  vi.stubEnv("CARBON_EDITION", edition);
  vi.stubEnv("WEBHOOK_ALLOWED_PRIVATE_ADDRESSES", "127.0.0.1");
  return import("./email.server");
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

const login = { secure: false, user: "user", pass: "pass" };

describe("a company's own mail server on Carbon Cloud", () => {
  it.each(["127.0.0.1", "localhost", "127.1", "::ffff:127.0.0.1"])(
    "is not connected to at %s",
    async (host) => {
      const { createSmtpTransport, deliverEmail } = await load("cloud");
      const connect = vi.spyOn(net, "connect");
      const smtp = await startSmtp();
      const transport = createSmtpTransport({
        ...login,
        host,
        port: smtp.port
      });
      await expect(transport.verify()).rejects.toThrow("private network");
      const sent = await deliverEmail(transport, {
        to: "a@b.com",
        subject: ""
      });
      expect(sent.error?.message).toContain("private network");
      expect(connect).not.toHaveBeenCalled();
      smtp.close();
    }
  );

  it("is not connected to when its name leads elsewhere by the time of the call", async () => {
    vi.spyOn(dns.promises, "lookup").mockResolvedValue([
      { address: "93.184.216.34", family: 4 }
    ] as never);
    const { createSmtpTransport } = await load("cloud");
    const smtp = await startSmtp();
    const transport = createSmtpTransport({
      ...login,
      host: "localhost",
      port: smtp.port
    });
    await expect(transport.verify()).rejects.toThrow("private network");
    smtp.close();
  });

  it("still sends to a public address", async () => {
    vi.spyOn(dns.promises, "lookup").mockResolvedValue([
      { address: "93.184.216.34", family: 4 }
    ] as never);
    const smtp = await startSmtp();
    // Stands in for the public server.
    vi.spyOn(net, "connect").mockImplementation((() =>
      new net.Socket().connect(smtp.port, smtp.host)) as never);
    const { createSmtpTransport, deliverEmail } = await load("cloud");
    const sent = await deliverEmail(
      createSmtpTransport({
        host: "mail.example.com",
        port: 587,
        secure: false
      }),
      { from: "x@acme.com", to: "a@b.com", subject: "hi" }
    );
    expect(sent.error).toBeNull();
    expect(smtp.received).toEqual([
      { to: ["a@b.com"], message: expect.stringContaining("Subject: hi") }
    ]);
    smtp.close();
  });
});

describe("a company's own mail server on a self-hosted install", () => {
  it("may be inside its network", async () => {
    const { createSmtpTransport, deliverEmail } = await load("enterprise");
    const smtp = await startSmtp();
    const sent = await deliverEmail(
      createSmtpTransport({ host: smtp.host, port: smtp.port, secure: false }),
      { from: "x@acme.com", to: "a@b.com", subject: "hi" }
    );
    expect(sent.error).toBeNull();
    smtp.close();
  });
});
